'use strict';

const syncAlarm = 'observatron-sync-retry';
const syncStateKey = 'observatronSyncRecording';
const syncStatusKey = 'observatronSyncStatus';
const syncPairKey = 'observatronSyncPairing';
const syncBodyLimit = 128 * 1024;
const sensitiveSyncField = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|password|passwd|pwd|passphrase|access[_-]?token|refresh[_-]?token|token|id[_-]?token|client[_-]?secret|secret|csrf[_-]?token|session[_-]?id|private[_-]?key)$/i;
let syncPairing;
let syncRecording;
let syncRunId;
let syncClientId;
let syncUsage = {count: 0, bytes: 0};
let syncConnection = 'offline';
let syncFailure = '';
let syncLastSaved;
let syncStatusTimer;
let syncHealthTimer;
let syncHealthSentAt = 0;
let syncFlushTimer;
let syncFlush;
let syncRetryDelay = 0;
let syncRetryAfter = 0;
let syncReady;
let syncTransition = Promise.resolve();

function syncRedactText(value) {
    return value
        .replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:\s*[^\r\n]+/gi, '$1: [redacted]')
        .replace(/\b(Bearer|Basic)\s+[\w.+/=~-]+/gi, '$1 [redacted]')
        .replace(/(["']?)(password|passwd|pwd|passphrase|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|csrf[_-]?token|token|secret)\1(\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^&\s,;<>}]+)/gi, '$1$2$1$3[redacted]');
}

function syncRedactUrl(value) {
    try {
        const url = new URL(value);
        if (!/^https?:$/.test(url.protocol)) return syncRedactText(value);
        let changed = Boolean(url.username || url.password);
        url.username = '';
        url.password = '';
        for (const key of new Set(url.searchParams.keys())) {
            if (sensitiveSyncField.test(key)) { url.searchParams.set(key, '[redacted]'); changed = true; }
        }
        const fragment = syncRedactText(url.hash);
        if (fragment !== url.hash) { url.hash = fragment; changed = true; }
        return changed ? url.href : value;
    } catch { return syncRedactText(value); }
}

function syncRedactValue(value) {
    if (Array.isArray(value)) return value.map(syncRedactValue);
    if (typeof value === 'string') return /^https?:\/\//i.test(value) ? syncRedactUrl(value) : syncRedactText(value);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
        [key, sensitiveSyncField.test(key) ? '[redacted]' : syncRedactValue(entry)]));
}

function syncTextBody(text, mime, enabled, encoded = false) {
    if (!enabled) return {state: 'disabled'};
    if (encoded || !(mime && /^(?:text\/|application\/(?:[a-z0-9.-]+\+)?(?:json|xml|javascript|graphql|x-www-form-urlencoded)(?:\s*;|$))/i.test(mime))) {
        return {state: 'omitted'};
    }
    if (typeof text !== 'string') return {state: 'unavailable'};
    let redacted = text;
    if (/json/i.test(mime)) {
        try {
            const parsed = JSON.parse(text);
            const original = JSON.stringify(parsed);
            const cleaned = JSON.stringify(syncRedactValue(parsed));
            if (cleaned !== original) redacted = cleaned;
        } catch { redacted = syncRedactText(text); }
    } else if (/x-www-form-urlencoded/i.test(mime)) {
        const fields = new URLSearchParams(text);
        for (const key of new Set(fields.keys())) {
            if (sensitiveSyncField.test(key)) fields.set(key, '[redacted]');
        }
        const cleaned = fields.toString();
        if (cleaned !== new URLSearchParams(text).toString()) redacted = cleaned;
        else redacted = syncRedactText(text);
    } else redacted = syncRedactText(text);
    const bytes = new TextEncoder().encode(redacted);
    return {state: bytes.length > syncBodyLimit ? 'truncated' : (redacted !== text ? 'redacted' : 'retained'),
        redacted: redacted !== text, text: new TextDecoder().decode(bytes.slice(0, syncBodyLimit))};
}

function syncStatus() {
    const session = sessions.at(-1);
    const target = sessionSyncTarget(session);
    const state = target && target.sessionId === syncRecording?.sessionId ? syncRecording.state : target ? 'finished' : undefined;
    return {paired: Boolean(syncPairing), origin: syncPairing?.origin, connection: syncConnection, error: syncFailure,
        pending: syncUsage.count, bytes: syncUsage.bytes, state, sessionId: syncRecording?.sessionId,
        currentSession: session && {id: session.id, name: session.name},
        canStart: Boolean(syncPairing && session && (!target || state === 'paused')),
        lastSynced: syncLastSaved};
}

function publishSyncStatus() {
    scheduleSyncHealth();
    if (syncStatusTimer !== undefined) return;
    syncStatusTimer = setTimeout(() => {
        syncStatusTimer = undefined;
        void chrome.storage.local.set({[syncStatusKey]: syncStatus()}).catch(() => {});
    }, 150);
}

function scheduleSyncHealth() {
    if (!syncClientId || !syncPairing || syncHealthTimer !== undefined) return;
    syncHealthTimer = setTimeout(() => {
        syncHealthTimer = undefined;
        syncHealthSentAt = Date.now();
        const {sessionId} = syncRecording || {};
        const tabs = [...captureSessions.values()].filter(session => session.syncCapture?.target.sessionId === sessionId &&
            session.syncCapture).length;
        const pending = Object.entries(syncUsage.sessions ?? {}).map(([id, totals]) => ({id, ...totals}));
        void syncRequest(syncPairing, 'sync-health', {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({clientId: syncClientId, sessionId, tabs, pending})}).catch(() => {});
    }, Math.max(300, 4000 - (Date.now() - syncHealthSentAt)));
}

function scheduleSyncFlush(delay = 250) {
    if (syncFlushTimer !== undefined || !syncPairing) return;
    syncFlushTimer = setTimeout(() => {
        syncFlushTimer = undefined;
        void flushSyncOutbox();
    }, Math.max(delay, syncRetryAfter - Date.now()));
}

async function syncRequest(pairing, path, init = {}) {
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + pairing.key);
    const response = await fetch(pairing.origin + '/api/v1/' + path, {
        ...init, headers, redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw Object.assign(new Error(error.error || 'Server returned HTTP ' + response.status + '.'), {status: response.status});
    }
    return response.json();
}

function markSyncOnline() {
    syncConnection = 'online';
    syncFailure = syncRecording?.gap || '';
    syncRetryDelay = 0;
    syncRetryAfter = 0;
    publishSyncStatus();
}

function queueSyncTransition(action) {
    const next = syncTransition.then(action);
    syncTransition = next.catch(() => {});
    return next;
}

async function handleSyncStorageFailure(error, target) {
    syncFailure = error.message || 'Chrome could not save data to the local queue.';
    if (target && syncRecording?.sessionId === target.sessionId && syncRecording.state === 'recording') {
        const paused = {...syncRecording, state: 'paused', gap: syncFailure};
        syncRecording = paused;
        await chrome.storage.local.set({[syncStateKey]: paused}).catch(() => {});
        await refreshSyncedCapture().catch(() => {});
    }
    publishSyncStatus();
}

async function storeSyncItems(items, target) {
    if (!items.length) return true;
    try {
        syncUsage = await appendSyncItems(items);
        publishSyncStatus();
        scheduleSyncFlush();
        return true;
    } catch (error) {
        await handleSyncStorageFailure(error, target);
        return false;
    }
}

function syncItem(target, kind, data, details = {}) {
    const {id = crypto.randomUUID(), time = Date.now(), tabId} = details;
    const tab = Number.isInteger(tabId) && syncRunId ? 'Tab ' + tabId + ' · ' + syncRunId.slice(0, 8) : undefined;
    return {serverId: target.serverId, event: {sessionId: target.sessionId, id, kind, time, tab, data}};
}

function syncTarget(url, time = Date.now()) {
    const state = syncRecording;
    if (!state || state.state !== 'recording' || time < state.since) return;
    if (url && (!isPageInObservedScope(url, options) || new URL(url).origin === syncPairing?.origin)) return;
    return state;
}

function recordSyncedEvent(kind, data, details = {}, target = syncTarget(data.pageUrl || data.url, details.time)) {
    if (!target) return Promise.resolve(false);
    const payload = kind === 'request' ? data : syncRedactValue(data);
    return storeSyncItems([syncItem(target, kind, payload, details)], target);
}

async function recordSyncedAttachment(asset, target, details) {
    if (!target || target.serverId !== syncPairing?.serverId) return;
    const id = crypto.randomUUID();
    try {
        const blob = asset.blob ?? await fetch(asset.url).then(response => {
            if (!response.ok) throw new Error('Chrome could not read the captured file.');
            return response.blob();
        });
        const event = syncItem(target, 'attachment', {filename: asset.filename, bytes: blob.size}, {...details, id});
        if (await storeSyncItems([event, {serverId: target.serverId, sessionId: target.sessionId, id, blob}], target)) return;
        throw new Error(syncFailure || 'Could not queue the evidence file.');
    } catch (error) {
        await recordSyncedEvent('attachment', {filename: asset.filename, bytes: 0, error: error.message}, {...details, id}, target);
    }
}

async function flushSyncOutbox() {
    if (syncFlush) return syncFlush;
    if (!syncPairing) return;
    const pairing = syncPairing;
    syncFlush = (async () => {
        try {
            for (let round = 0; round < 8; round++) {
                if (syncPairing !== pairing) return;
                const items = await readSyncItems();
                if (!items.length) {
                    if (round === 0) {
                        const {serverId} = await syncRequest(pairing, 'status');
                        if (serverId !== pairing.serverId) throw new Error('The paired server changed.');
                        markSyncOnline();
                    }
                    break;
                }
                const first = items[0];
                if (first.serverId !== pairing.serverId) throw new Error('Pending data belongs to another Observatron Server.');
                let batch = [first];
                if (!first.blob) {
                    batch = [];
                    let bytes = 16;
                    for (const item of items) {
                        if (item.blob || item.serverId !== pairing.serverId || bytes + item.size > syncBatchLimit) break;
                        batch.push(item);
                        bytes += item.size;
                    }
                    const result = await syncRequest(pairing, 'events', {method: 'POST', headers: {'Content-Type': 'application/json'},
                        body: JSON.stringify({events: batch.map(item => ({...item.event, sequence: item.sequence}))})});
                    if (result.accepted !== batch.length) throw new Error('The server did not acknowledge the batch.');
                } else {
                    const {sessionId, id, blob} = first;
                    const chunkSize = pairing.chunkSize;
                    try {
                        let offset = 0;
                        while (true) {
                            const result = await syncRequest(pairing, 'sessions/' + sessionId + '/attachments/' + id + '/' + offset / chunkSize,
                                {method: 'PUT', body: blob.slice(offset, offset + chunkSize)});
                            if (result.complete) break;
                            if (!Number.isSafeInteger(result.bytes) || result.bytes <= offset || result.bytes >= blob.size ||
                                result.bytes % chunkSize !== 0) throw new Error('The server did not acknowledge the evidence.');
                            offset = result.bytes;
                        }
                    } catch (error) {
                        if (error.status !== 410) throw error;
                    }
                }
                syncUsage = await acknowledgeSyncItems(batch);
                syncLastSaved = new Date().toISOString();
                markSyncOnline();
            }
            if (syncUsage.count) scheduleSyncFlush();
        } catch (error) {
            syncConnection = 'offline';
            syncFailure = error.message;
            syncRetryDelay = Math.min(30000, syncRetryDelay * 2 || 1000);
            syncRetryAfter = Date.now() + syncRetryDelay;
            clearTimeout(syncFlushTimer);
            syncFlushTimer = undefined;
            scheduleSyncFlush();
            publishSyncStatus();
        }
    })().finally(() => { syncFlush = undefined; });
    return syncFlush;
}

function sessionSyncTarget(session) {
    return session?.serverSync;
}

function sessionSyncPayload(session, recording) {
    const {name, charter, startDate, startedAt, environment} = session;
    return {name, charter, startDate, startedAt, environment, state: recording.state,
        captureBodies: recording.captureBodies, endedAt: recording.endedAt};
}

async function writeSyncedSession(session, state) {
    const payload = sessionSyncPayload(session, state);
    return recordSyncedEvent('session', payload, {id: state.sessionId}, state);
}

async function newSyncTarget(enabled, captureBodies) {
    await restoreSessionSync();
    if (enabled && syncPairing) return {sessionId: crypto.randomUUID(), serverId: syncPairing.serverId,
        captureBodies: captureBodies !== false};
}

async function switchSyncedSession(previous, session) {
    return queueSyncTransition(async () => {
        if (syncRecording && syncRecording.state !== 'finished' && previous) await changeSyncRecording(previous, 'finish');
        const target = sessionSyncTarget(session);
        if (!target) {
            syncRecording = undefined;
            await chrome.storage.local.remove(syncStateKey);
            publishSyncStatus();
            return;
        }
        syncDetachedTabs.clear();
        const recording = {...target, state: 'recording', since: Date.now()};
        if (!(await writeSyncedSession(session, recording))) throw new Error(syncFailure);
        await chrome.storage.local.set({[syncStateKey]: recording});
        syncRecording = recording;
        await refreshSyncedCapture();
        publishSyncStatus();
    });
}

async function changeSyncRecording(session, action) {
    const target = syncRecording;
    if (!target || sessionSyncTarget(session)?.sessionId !== target.sessionId || target.state === 'finished') return;
    if (action === 'resume' && target.state === 'paused' && syncUsage.bytes >= syncOutboxLimit - syncBatchLimit) {
        throw new Error('Let the pending uploads finish before resuming.');
    }
    const state = action === 'resume' ? 'recording' : action === 'finish' ? 'finished' : 'paused';
    const recording = {...target, state, since: state === 'recording' ? Date.now() : target.since,
        endedAt: state === 'finished' ? new Date().toISOString() : undefined, gap: undefined};
    if (!(await writeSyncedSession(session, recording))) throw new Error(syncFailure);
    syncRecording = recording;
    await chrome.storage.local.set({[syncStateKey]: recording});
    if (target.gap || state === 'paused') await recordSyncedEvent('capture-gap', {
        title: target.gap || 'Recording paused'
    }, {}, recording);
    if (state === 'recording') {
        syncFailure = '';
        syncDetachedTabs.clear();
    }
    await refreshSyncedCapture();
    publishSyncStatus();
}

async function syncSessionEdit(session) {
    const target = sessionSyncTarget(session);
    if (!target || target.serverId !== syncPairing?.serverId) return;
    const state = syncRecording?.sessionId === target.sessionId ? syncRecording : {...target, state: 'finished'};
    await writeSyncedSession(session, state);
}

async function syncNotes(before, after) {
    await restoreSessionSync();
    if (!syncPairing) return;
    const previous = new Map((before ?? []).map(note => [note.id, JSON.stringify(note)]));
    const items = [];
    for (const note of after ?? []) {
        if (previous.get(note.id) === JSON.stringify(note)) continue;
        const target = sessionSyncTarget(sessions.find(session => session.id === note.sessionId));
        if (!target || target.serverId !== syncPairing.serverId) continue;
        const time = Date.parse(note.timestamp);
        const item = syncItem(target, 'note', syncRedactValue(note), {id: 'note-' + note.id, time: Number.isFinite(time) ? time : Date.now()});
        item.event.tab = note.syncTab;
        items.push(item);
    }
    await storeSyncItems(items, syncRecording);
}

function restoreSessionSync() {
    if (!syncReady) {
        syncReady = (async () => {
            const stored = await chrome.storage.local.get([syncPairKey, syncStateKey, 'observatronSyncClientId']);
            syncPairing = stored[syncPairKey];
            syncRecording = stored[syncStateKey];
            syncClientId = stored.observatronSyncClientId;
            if (!syncPairing) { publishSyncStatus(); return; }
            if (!syncClientId) {
                syncClientId = crypto.randomUUID();
                await chrome.storage.local.set({observatronSyncClientId: syncClientId});
            }
            const {observatronSyncRun} = await chrome.storage.session.get('observatronSyncRun');
            syncRunId = observatronSyncRun || crypto.randomUUID();
            if (!observatronSyncRun) await chrome.storage.session.set({observatronSyncRun: syncRunId});
            syncUsage = await readSyncUsage();
            const active = sessions.at(-1);
            const activeTarget = sessionSyncTarget(active);
            const previousId = syncRecording?.sessionId;
            const recoverActive = activeTarget?.serverId === syncPairing.serverId && activeTarget.sessionId !== previousId;
            if (active && (recoverActive || (!activeTarget && previousId))) {
                const previous = previousId && sessions.find(session => sessionSyncTarget(session)?.sessionId === previousId);
                await switchSyncedSession(previous, active);
            }
            if (syncRecording?.state === 'recording') {
                if (!observatronSyncRun) await recordSyncedEvent('capture-gap', {
                    title: 'Capture restarted', detail: 'Chrome or Observatron was reloaded during the session.'
                }, {}, syncRecording);
                await refreshSyncedCapture();
            }
            await chrome.alarms.create(syncAlarm, {periodInMinutes: 0.5});
            scheduleSyncFlush();
            publishSyncStatus();
        })().catch(error => handleSyncStorageFailure(error, syncRecording));
    }
    return syncReady;
}

async function pairSyncServer(address, key) {
    const url = new URL(address);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash || typeof key !== 'string' || !/^[a-f\d]{64}$/i.test(key)) {
        throw new Error('Enter a local address such as http://127.0.0.1:37685 and the server pairing key.');
    }
    const pair = {origin: url.origin, key};
    const {serverId, chunkSize} = await syncRequest(pair, 'status');
    if (!/^[a-f\d-]{36}$/i.test(serverId) || chunkSize !== 8 * 1024 * 1024) throw new Error('This is not a compatible Observatron Server.');
    if (syncPairing && syncPairing.serverId !== serverId &&
        ((await readSyncUsage()).count || (syncRecording && syncRecording.state !== 'finished'))) {
        throw new Error('Finish the recording and sync the pending data before pairing with another server.');
    }
    if (syncRecording && syncRecording.serverId !== serverId) {
        syncRecording = undefined;
        await chrome.storage.local.remove(syncStateKey);
    }
    syncPairing = {...pair, serverId, chunkSize};
    const {observatronSyncRun} = await chrome.storage.session.get('observatronSyncRun');
    syncRunId = observatronSyncRun || crypto.randomUUID();
    await chrome.storage.session.set({observatronSyncRun: syncRunId});
    syncClientId ??= crypto.randomUUID();
    await chrome.storage.local.set({[syncPairKey]: syncPairing, observatronSyncClientId: syncClientId});
    await chrome.alarms.create(syncAlarm, {periodInMinutes: 0.5});
    markSyncOnline();
    scheduleSyncFlush();
}

async function handleSyncUi(request) {
    await restoreSessionSync();
    if (request.action === 'pair') await pairSyncServer(request.origin, request.key);
    if (request.action === 'retry') await flushSyncOutbox();
    if (request.action === 'start') {
        const write = sessionWrite.then(async () => {
            const status = syncStatus();
            if (!status.currentSession || status.currentSession.id !== request.sessionId) {
                throw new Error('The active session changed. Check the current session and try again.');
            }
            if (status.state === 'recording') return;
            if (!status.canStart) throw new Error('Start a new session to sync it to the server.');
            if (status.state === 'paused') {
                await queueSyncTransition(() => changeSyncRecording(sessions.at(-1), 'resume'));
            } else {
                await enableCurrentSessionSync(request);
            }
        });
        sessionWrite = write.catch(() => {});
        await write;
    }
    if (['pause', 'resume', 'finish'].includes(request.action)) {
        await queueSyncTransition(() => changeSyncRecording(sessions.at(-1), request.action));
    }
    return {success: true, status: syncStatus()};
}

function syncReportChanges(changes) {
    if (syncRecording?.state !== 'recording') return;
    for (const [key, change] of Object.entries(changes)) {
        const match = /^observatron-(html-comments|performance|html-validation|compatibility|broken-links|broken-images|accessibility):(\d+)$/.exec(key);
        const report = change.newValue;
        if (!match || !report || report.running || !report.url) continue;
        const [, review, tab] = match;
        syncReview(review, Number(tab), report);
    }
}

function syncReview(review, tabId, report) {
    const target = syncTarget(report.url);
    if (!target) return;
    const id = crypto.randomUUID();
    const summary = {...report, title: review};
    const findings = [];
    for (const [field, value] of Object.entries(report)) {
        if (!Array.isArray(value)) continue;
        summary[field] = value.length;
        for (const entry of value) findings.push({reviewId: id, title: review + ' · ' + field, pageUrl: report.url, entry});
    }
    const items = [syncItem(target, 'review', syncRedactValue(summary), {tabId, id}),
        ...findings.map(finding => syncItem(target, 'review', syncRedactValue(finding), {tabId}))];
    void storeSyncItems(items, target);
}

chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === syncAlarm) void optionsReady.then(restoreSessionSync).then(flushSyncOutbox);
});

globalThis.observatronSync = {
    restore: restoreSessionSync, ui: handleSyncUi, newTarget: newSyncTarget, changeSession: switchSyncedSession,
    sessionEdit: syncSessionEdit, notes: syncNotes, target: syncTarget, record: recordSyncedEvent,
    attachment: recordSyncedAttachment, reviewChanges: syncReportChanges, review: syncReview, textBody: syncTextBody, redact: syncRedactValue,
    tab: tabId => Number.isInteger(tabId) && syncRunId ? 'Tab ' + tabId + ' · ' + syncRunId.slice(0, 8) : undefined
};
