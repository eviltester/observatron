'use strict';

const proxyPreferencesKey = 'observatronSyncProxyPreferences';
const proxyLeaseKey = 'observatronSyncProxyLease';
const proxyScope = 'regular_only';
const proxyMarker = '// Observatron session proxy';
let syncProxyPreferences = {enabled: false, mode: 'import', sendChromeTraffic: false};
let syncProxyLease;
let syncProxyStatus = {state: 'off'};
let syncProxyTransition = Promise.resolve();

function syncSendsChromeTraffic() {
    return !syncProxyPreferences.enabled || syncProxyPreferences.sendChromeTraffic;
}

async function restoreSyncProxy() {
    const stored = await chrome.storage.local.get([proxyPreferencesKey, proxyLeaseKey]);
    if (stored[proxyPreferencesKey]) syncProxyPreferences = stored[proxyPreferencesKey];
    syncProxyLease = stored[proxyLeaseKey];
}

function setSyncProxyStatus(state, message, count) {
    const status = {state, message, count};
    if (JSON.stringify(status) === JSON.stringify(syncProxyStatus)) return;
    syncProxyStatus = status;
    publishSyncStatus();
}

function ownsChromeProxy(setting, lease) {
    return setting.levelOfControl === 'controlled_by_this_extension' &&
        setting.value?.mode === 'pac_script' && setting.value.pacScript?.data === lease.script;
}

function proxyCaptureCommand(pairing, sessionId, owner, action, details = {}) {
    return syncRequest(pairing, 'sessions/' + sessionId + '/proxy', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify({action, owner, ...details})});
}

async function releaseSyncProxy() {
    const lease = syncProxyLease;
    if (!lease) return;
    if (chrome.proxy?.settings) {
        const setting = await chrome.proxy.settings.get({incognito: false});
        if (ownsChromeProxy(setting, lease)) await chrome.proxy.settings.clear({scope: proxyScope});
    }
    await chrome.storage.local.remove(proxyLeaseKey);
    syncProxyLease = undefined;
    if (syncPairing?.serverId === lease.serverId) {
        try { return await proxyCaptureCommand(syncPairing, lease.sessionId, lease.owner, 'stop'); }
        catch (error) {
            if (error.status !== 404 && error.status !== 410) return {state: 'error', error: 'Chrome proxy cleared. The server will stop the capture when it loses the connection.'};
        }
    }
}

async function reconcileSyncProxy() {
    const preferences = syncProxyPreferences;
    const desired = preferences.enabled && syncPairing && syncRecording?.state === 'recording' ? syncRecording : undefined;
    try {
        let stopped;
        if (syncProxyLease && (!desired || syncProxyLease.sessionId !== desired.sessionId ||
            syncProxyLease.serverId !== syncPairing?.serverId || syncProxyLease.owner !== syncRunId || syncProxyLease.mode !== preferences.mode)) {
            stopped = await releaseSyncProxy();
            setSyncProxyStatus(stopped?.state ?? 'off', stopped?.error, stopped?.entries);
        }
        if (!desired) {
            if (!preferences.enabled && stopped?.state !== 'error') setSyncProxyStatus('off');
            return;
        }
        if (!chrome.proxy?.settings) {
            throw new Error('Chrome proxy settings are unavailable. Reload Observatron in chrome://extensions.');
        }
        const setting = await chrome.proxy.settings.get({incognito: false});
        if (!['controllable_by_this_extension', 'controlled_by_this_extension'].includes(setting.levelOfControl)) {
            throw new Error('Chrome proxy settings are controlled by another extension or policy.');
        }
        const report = syncProxyLease
            ? await proxyCaptureCommand(syncPairing, desired.sessionId, syncRunId, 'status')
            : await proxyCaptureCommand(syncPairing, desired.sessionId, syncRunId, 'start', {mode: preferences.mode});
        if (report.state === 'error') throw new Error(report.error);
        if (report.state !== 'capturing' || !Number.isInteger(report.port) || report.port < 1 || report.port > 65535) {
            throw new Error('The local proxy stopped. Retry sync to restart capture.');
        }
        const script = proxyMarker + '\nfunction FindProxyForURL() { return "PROXY 127.0.0.1:' + report.port + '; DIRECT"; }';
        if (!syncProxyLease || !ownsChromeProxy(setting, syncProxyLease) || syncProxyLease.script !== script) {
            syncProxyLease = {sessionId: desired.sessionId, serverId: desired.serverId, owner: syncRunId, mode: preferences.mode, script};
            await chrome.storage.local.set({[proxyLeaseKey]: syncProxyLease});
            await chrome.proxy.settings.set({scope: proxyScope, value: {mode: 'pac_script', pacScript: {data: script}}});
            if (!ownsChromeProxy(await chrome.proxy.settings.get({incognito: false}), syncProxyLease)) {
                throw new Error('Chrome did not apply the Observatron proxy.');
            }
        }
        setSyncProxyStatus('capturing', report.warning, report.entries);
    } catch (error) {
        await releaseSyncProxy().catch(() => {});
        if (error.status === 404 || error.status === 409 && syncConnection === 'offline') {
            setSyncProxyStatus('waiting', 'Waiting for the session to reach Observatron Server.');
        } else {
            setSyncProxyStatus('error', error.message);
            if (desired && !error.status) void proxyCaptureCommand(syncPairing, desired.sessionId, syncRunId, 'error',
                {message: error.message.slice(0, 500)}).catch(() => {});
        }
    }
}

function refreshSyncProxy() {
    const updated = syncProxyTransition.then(reconcileSyncProxy);
    syncProxyTransition = updated.catch(() => {});
    return updated;
}

async function updateSyncProxyPreferences(request) {
    if (!['import', 'live'].includes(request.mode)) throw new Error('Choose a mitmproxy capture mode.');
    if (request.enabled && !chrome.proxy?.settings) {
        throw new Error('Chrome proxy settings are unavailable. Reload Observatron in chrome://extensions.');
    }
    const previous = syncSendsChromeTraffic();
    const preferences = {enabled: request.enabled === true, mode: request.mode, sendChromeTraffic: request.sendChromeTraffic === true};
    await chrome.storage.local.set({[proxyPreferencesKey]: preferences});
    syncProxyPreferences = preferences;
    if (previous !== syncSendsChromeTraffic()) resetSyncedRequests();
    await refreshSyncProxy();
    publishSyncStatus();
}
