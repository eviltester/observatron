'use strict';

const syncDetachedTabs = new Set();
const syncTabGaps = new Map();

function openSyncedTabGap(tabId, target, pageUrl, title, detail) {
    if (syncTabGaps.get(tabId)?.sessionId === target.sessionId) return;
    const event = {id: crypto.randomUUID(), time: Date.now(), tabId};
    const data = {gapType: 'chrome-tab', pageUrl, title, detail};
    const pending = recordSyncedEvent('capture-gap', data, event, target);
    syncTabGaps.set(tabId, {sessionId: target.sessionId, event, data, pending});
    void pending.catch(error => console.warn('Could not record the capture gap:', error.message));
}

function closeSyncedTabGap(tabId, target) {
    const gap = syncTabGaps.get(tabId);
    if (!gap) return;
    syncTabGaps.delete(tabId);
    if (gap.sessionId !== target.sessionId) return;
    const resumedAt = Date.now();
    void gap.pending.catch(() => {}).then(() =>
        recordSyncedEvent('capture-gap', {...gap.data, resumedAt}, gap.event, target))
        .catch(error => console.warn('Could not record capture recovery:', error.message));
}

async function refreshSyncedCapture() {
    const tabs = await chrome.tabs.query({});
    await Promise.allSettled(tabs.map(tab => refreshSyncedTab(tab.id, tab.pendingUrl || tab.url)));
}

function refreshSyncedTab(tabId, url, provisional = false) {
    if (!Number.isInteger(tabId)) return;
    const target = url && syncTarget(url);
    const existing = captureSessions.get(tabId);
    if ((!target || syncDetachedTabs.has(tabId)) && !existing?.syncCapture) return;
    return queueCaptureAction(tabId, async session => {
        const desired = url && !syncDetachedTabs.has(tabId) && syncTarget(url);
        const run = session.syncCapture;
        if (desired && run?.target === desired) return;
        if (run) {
            endSyncedRequests(session, 'Recording stopped or navigation left scope');
            session.syncCapture = undefined;
        }
        if (!desired) {
            if (!session.targets) return;
            const enabled = ['Network', 'Runtime'].filter(domain => isCaptureDomainActive(session, domain));
            if (!enabled.length) await disconnectCaptureDebugger(session);
            else for (const domain of ['Network', 'Runtime'].filter(domain => !enabled.includes(domain))) {
                await Promise.all([...session.targets.values()].map(child => sendCaptureCommand(child, domain + '.disable')));
            }
            return;
        }
        session.pageUrl = url;
        setCaptureScope(session, options);
        const domains = ['Network', 'Runtime'].filter(domain => !isCaptureDomainActive(session, domain));
        const newConnection = !session.targets;
        try {
            const targets = await connectCaptureDebugger(session);
            const root = targets.get('');
            const frame = await sendCaptureCommand(root, 'Page.getFrameTree');
            session.rootFrameId = frame?.frameTree?.frame?.id;
            session.syncCapture = {target: desired, requests: new Map(), since: Date.now()};
            for (const domain of domains) {
                await chrome.debugger.sendCommand(root, domain + '.enable');
                await Promise.all([...targets.values()].filter(child => child.sessionId)
                    .map(child => sendCaptureCommand(child, domain + '.enable')));
            }
            if (newConnection) await sendCaptureCommand(root, 'Target.setAutoAttach', childTargets);
            closeSyncedTabGap(tabId, desired);
        } catch (error) {
            session.syncCapture = undefined;
            if (session.targets && !isCaptureDomainActive(session, 'Network') && !isCaptureDomainActive(session, 'Runtime')) {
                await disconnectCaptureDebugger(session);
            }
            // Chrome may still be on a restricted URL before the new page commits.
            if (provisional) return;
            syncDetachedTabs.add(tabId);
            openSyncedTabGap(tabId, desired, url, 'Could not record this tab', error.message);
        }
    });
}

function saveSyncedRequest(session, run, entry) {
    if (!syncSendsChromeTraffic()) return;
    return recordSyncedEvent('request', {...entry.data}, {id: entry.id, time: entry.time, tabId: session.tabId}, run.target);
}

function resetSyncedRequests() {
    for (const session of captureSessions.values()) {
        if (session.syncCapture) session.syncCapture = {...session.syncCapture, requests: new Map()};
    }
}

function endSyncedRequests(session, reason, prefix) {
    const run = session.syncCapture;
    if (!run) return;
    for (const [key, entry] of run.requests) {
        if (prefix !== undefined && !key.startsWith(prefix)) continue;
        if (entry.data.result === 'Pending') {
            entry.data.result = 'Incomplete';
            entry.data.detail = reason;
            void saveSyncedRequest(session, run, entry);
        }
        run.requests.delete(key);
    }
}

function saveSyncedResponse(entry, response) {
    const {status, statusText, headers, fromDiskCache, fromServiceWorker, mimeType} = response;
    Object.assign(entry.data, {status, statusText, responseHeaders: syncRedactValue(headers || {}), fromDiskCache, fromServiceWorker});
    entry.responseMime = mimeType || captureContentType(headers);
}

function syncNetworkEvent(session, source, method, params, key) {
    const run = session.syncCapture;
    if (!run || !syncSendsChromeTraffic() || !syncTarget(session.pageUrl) || run.target !== syncRecording) return;
    const entry = run.requests.get(key);
    if (method === 'Network.requestWillBeSent') {
        if (entry && params.redirectResponse) {
            saveSyncedResponse(entry, params.redirectResponse);
            entry.data.result = 'Redirect';
            if (Number.isFinite(params.timestamp - entry.started)) {
                entry.data.duration = Math.max(0, Math.round((params.timestamp - entry.started) * 1000));
            }
            void saveSyncedRequest(session, run, entry);
            void entry.post?.then(post => {
                if (session.syncCapture !== run) return;
                entry.data.requestBody = post;
                return saveSyncedRequest(session, run, entry);
            }).catch(() => {});
        }
        run.requests.delete(key);
        const request = params.request;
        if (!/^https?:\/\//i.test(request.url) || new URL(request.url).origin === syncPairing?.origin) return;
        const next = {id: crypto.randomUUID(), time: Number.isFinite(params.wallTime) ? params.wallTime * 1000 : Date.now(),
            started: params.timestamp, data: {source: 'chrome', url: syncRedactUrl(request.url), pageUrl: syncRedactUrl(session.pageUrl),
                frame: params.frameId, resourceType: params.type, method: request.method, result: 'Pending',
                requestHeaders: syncRedactValue(request.headers || {}),
                requestBody: {state: run.target.captureBodies ? 'unavailable' : 'disabled'},
                responseBody: {state: run.target.captureBodies ? 'unavailable' : 'disabled'}}};
        const mime = captureContentType(request.headers);
        if (request.postData !== undefined) next.data.requestBody = syncTextBody(request.postData, mime, run.target.captureBodies);
        else if (request.hasPostData && run.target.captureBodies) {
            next.post = sendCaptureCommand(source, 'Network.getRequestPostData', {requestId: params.requestId})
                .then(result => syncTextBody(result?.postData, mime, true));
        }
        run.requests.set(key, next);
        void saveSyncedRequest(session, run, next);
    } else if (entry && method === 'Network.responseReceived') {
        saveSyncedResponse(entry, params.response);
    } else if (entry && (method === 'Network.loadingFinished' || method === 'Network.loadingFailed')) {
        run.requests.delete(key);
        const completed = method === 'Network.loadingFinished';
        entry.data.result = completed ? 'Completed' : 'Failed';
        if (!completed) entry.data.detail = syncRedactText(params.errorText || 'Request failed');
        if (Number.isFinite(params.timestamp - entry.started)) entry.data.duration = Math.max(0, Math.round((params.timestamp - entry.started) * 1000));
        if (Number.isFinite(params.encodedDataLength)) entry.data.encodedBytes = params.encodedDataLength;
        void saveSyncedRequest(session, run, entry);
        const mime = entry.responseMime || captureContentType(entry.data.responseHeaders);
        const permitted = syncTextBody(undefined, mime, run.target.captureBodies).state === 'unavailable';
        const response = completed && permitted && entry.data.status !== 204 && params.encodedDataLength <= 8 * 1024 * 1024
            ? sendCaptureCommand(source, 'Network.getResponseBody', {requestId: params.requestId}) : undefined;
        void Promise.all([entry.post, response]).then(([post, body]) => {
            if (session.syncCapture !== run) return;
            if (post) entry.data.requestBody = post;
            if (completed) {
                entry.data.responseBody = permitted && params.encodedDataLength > 8 * 1024 * 1024
                    ? {state: 'omitted', reason: 'Response exceeds the capture buffer'}
                    : syncTextBody(body?.body, mime, run.target.captureBodies, body?.base64Encoded);
            }
            return saveSyncedRequest(session, run, entry);
        }).catch(() => {});
    }
}

function syncCaptureDetached(session, reason) {
    if (!session.syncCapture) return;
    endSyncedRequests(session, 'Chrome ended debugging');
    const {target} = session.syncCapture;
    session.syncCapture = undefined;
    syncDetachedTabs.add(session.tabId);
    openSyncedTabGap(session.tabId, target, session.pageUrl, 'Chrome ended capture on this tab', reason);
}

globalThis.observatronSyncNetwork = {
    tab: refreshSyncedTab, refresh: refreshSyncedCapture, network: syncNetworkEvent, closeRequests: endSyncedRequests,
    detached: syncCaptureDetached,
    closed(tabId) {
        syncDetachedTabs.delete(tabId);
        syncTabGaps.delete(tabId);
    }
};
