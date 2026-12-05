'use strict';

// Pairing authenticates the connection. Browser commands target the active, monitored document.
let browserChannel;
let browserChannelRetry;
let browserChannelDelay = 1500;
let browserControl;
let browserControlRevision = 0;
const browserControlPanels = new Set();

function sendBrowserChannel(message) {
    if (!browserChannel?.ready || browserChannel.socket.readyState !== WebSocket.OPEN) return false;
    browserChannel.socket.send(JSON.stringify(message));
    return true;
}

function publishBrowserOptions(current = options) {
    const settings = Object.fromEntries(Object.keys(getDefaultOptions()).map(key => [key, current[key]]));
    if (syncClientId) sendBrowserChannel({type: 'options', browserId: syncClientId, options: settings});
    if (browserControl && !isPageInObservedScope(browserControl.url, current)) {
        revokeBrowserControl('This page is outside the updated observation scope.');
    }
    if (syncMcpControlsEnabled) void refreshBrowserControl(current);
}

function publishBrowserControl() {
    sendBrowserChannel({type: 'controls', target: browserControl?.target});
    publishSyncStatus(false);
}

function browserChannelReady() {
    return Boolean(syncMcpControlsEnabled && browserChannel?.ready && browserControl);
}

function browserControlSessionId() {
    const {state, sessionId} = syncStatus();
    return ['recording', 'paused'].includes(state) ? sessionId : undefined;
}

function revokeBrowserControl(reason) {
    browserControlRevision++;
    const control = browserControl;
    if (!control) return;
    browserControl = undefined;
    for (const [id, {panel, result}] of control.requests) {
        try { panel.port.postMessage({type: 'cancel', id}); } catch { /* The panel closed. */ }
        result({error: reason || 'MCP browser controls were disabled.'});
    }
    control.requests.clear();
    publishBrowserControl();
}

async function refreshBrowserControl(current = options) {
    if (!syncMcpControlsEnabled || !browserChannel?.ready) {
        revokeBrowserControl();
        return;
    }
    const revision = ++browserControlRevision;
    try {
        const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
        if (revision !== browserControlRevision) return;
        const url = tab?.url;
        if (!isPageInObservedScope(url, current) || (tab.pendingUrl && tab.pendingUrl !== url)) {
            revokeBrowserControl('The active page is outside the observation scope or still loading.');
            return;
        }
        const frame = await chrome.webNavigation.getFrame({tabId: tab.id, frameId: 0});
        if (revision !== browserControlRevision) return;
        if (!frame?.documentId || frame.url !== url) {
            revokeBrowserControl('The active page is still loading.');
            return;
        }
        const sessionId = browserControlSessionId();
        if (browserControl?.tabId === tab.id && browserControl.url === url &&
            browserControl.documentId === frame.documentId && browserControl.target.sessionId === sessionId) return;
        revokeBrowserControl('The active page or synced session changed.');
        browserControl = {tabId: tab.id, url, windowId: tab.windowId, documentId: frame.documentId, requests: new Map(),
            target: {id: crypto.randomUUID(), sessionId, tab: globalThis.observatronSync.tab(tab.id), url: syncRedactUrl(url)}};
        publishBrowserControl();
    } catch {
        if (revision === browserControlRevision) revokeBrowserControl('The active page is unavailable.');
    }
}

function requestBrowserNotes(channel) {
    for (const session of sessions) {
        const target = session.serverSync;
        if (target?.serverId !== channel.pairing.serverId || channel.requested.has(target.sessionId)) continue;
        if (sendBrowserChannel({type: 'notes', sessionId: target.sessionId, after: 0})) channel.requested.add(target.sessionId);
    }
}

async function receiveBrowserNotes(channel, serverSessionId, incoming) {
    const local = sessions.find(session => session.serverSync?.serverId === channel.pairing.serverId &&
        session.serverSync.sessionId === serverSessionId);
    if (!local || !Array.isArray(incoming) || !incoming.length || browserChannel !== channel) return;
    await updateNotes(notes => {
        if (browserChannel !== channel) return false;
        const indices = new Map(notes.map((note, index) => [note.id, index]));
        let changed = false;
        for (const incomingNote of incoming) {
            if (!Number.isSafeInteger(incomingNote?.mcpRevision) || incomingNote.mcpRevision <= 0 ||
                typeof incomingNote.id !== 'string') continue;
            const index = indices.get(incomingNote.id);
            if (index !== undefined && incomingNote.mcpRevision <= (notes[index].mcpRevision ?? 0)) continue;
            const note = {...incomingNote, sessionId: local.id};
            if (index === undefined) { indices.set(note.id, notes.length); notes.push(note); }
            else {
                // Keep browser-only evidence and activity, including values that were redacted in transit.
                const {text, type, status, closingNote, mcpRevision, mcpTextRevision} = note;
                const prior = notes[index];
                const editedText = (mcpTextRevision ?? 0) > (prior.mcpTextRevision ?? 0);
                notes[index] = {...prior, text: editedText ? text : prior.text, type, status, closingNote, mcpRevision, mcpTextRevision};
            }
            changed = true;
        }
        return changed;
    });
}

async function relayBrowserCommand(channel, message) {
    const {id, targetId, action, args} = message;
    const control = browserControl;
    const result = response => {
        if (browserChannel === channel) sendBrowserChannel({type: 'result', id, ...response});
    };
    try {
        if (!syncMcpControlsEnabled || control?.target.id !== targetId) throw new Error('MCP controls are no longer enabled for this page.');
        const [tab, [activeTab], frame] = await Promise.all([
            requireObservedPanelTab(control.tabId, control.url), chrome.tabs.query({active: true, lastFocusedWindow: true}),
            chrome.webNavigation.getFrame({tabId: control.tabId, frameId: 0})
        ]);
        if (!tab.active || activeTab?.id !== tab.id || frame?.documentId !== control.documentId || control !== browserControl ||
            browserControlSessionId() !== control.target.sessionId) {
            throw new Error('The active page or synced session changed. List browser controls again.');
        }
        if (!control.target.sessionId && !['start_session', 'update_options'].includes(action)) {
            throw new Error('Start a synced session before running this action.');
        }
        if (['pause_sync', 'resume_sync', 'finish_sync'].includes(action)) {
            const state = syncStatus().state;
            if (action === 'finish_sync' || (action === 'pause_sync' && state === 'recording') ||
                (action === 'resume_sync' && state === 'paused')) {
                await queueSyncTransition(() => {
                    if (browserControl !== control) throw new Error('MCP controls are no longer enabled for this page.');
                    return changeSyncRecording(activeObservatronSession(sessions), action.split('_')[0]);
                });
            }
            result({result: {state: syncStatus().state}});
            return;
        }
        if (action === 'start_session' || action === 'edit_session') {
            const start = action === 'start_session';
            const write = sessionWrite.then(async () => {
                if (browserControl !== control) throw new Error('MCP controls are no longer enabled for this page.');
                const current = sessions.at(-1);
                const session = args.session ?? {};
                const updated = await saveSession({...session, method: start ? 'startSession' : 'editSessionCharter',
                    sessionId: current?.id, charter: session.charter ?? (start ? '' : current?.charter ?? ''), syncSession: true});
                const active = updated.at(-1);
                return {sessionId: active.serverSync.sessionId, name: active.name};
            });
            sessionWrite = write.catch(() => {});
            result({result: await write});
            return;
        }
        if (action === 'update_options') {
            const edits = validateMcpOptionEdits(args.options);
            const next = await writeObservatronOptions(current => {
                if (browserControl !== control) throw new Error('MCP controls are no longer enabled for this page.');
                return {...current, ...edits};
            });
            publishBrowserOptions(next);
            result({result: {updated: Object.keys(edits)}});
            return;
        }
        const panel = [...browserControlPanels].find(entry => entry.tabId === tab.id && entry.url === tab.url);
        if (!panel) throw new Error('Open the Observatron side panel on the active tab to run this action.');
        control.requests.set(id, {panel, result});
        panel.port.postMessage({type: 'command', id, action, args, tabId: tab.id, pageUrl: tab.url, documentId: frame.documentId});
    } catch (error) {
        control?.requests.delete(id);
        result({error: error.message});
    }
}

function refreshBrowserChannel() {
    if (!syncPairing || typeof WebSocket !== 'function') return;
    if (!syncMcpControlsEnabled) revokeBrowserControl();
    if (browserChannel?.pairing === syncPairing) {
        if (browserChannel.ready) {
            requestBrowserNotes(browserChannel);
            if (syncMcpControlsEnabled && (!browserControl || browserControlSessionId() !== browserControl.target.sessionId)) {
                void refreshBrowserControl();
            }
        }
        return;
    }
    if (browserChannelRetry !== undefined && !browserChannel) return;
    if (browserChannel) {
        browserChannel.socket.close();
        revokeBrowserControl('The paired server changed.');
    }
    clearTimeout(browserChannelRetry);
    browserChannelRetry = undefined;
    const pairing = syncPairing;
    const socket = new WebSocket(pairing.origin.replace(/^http:/, 'ws:') + '/api/v1/browser-channel');
    const channel = {socket, pairing, requested: new Set(), ready: false};
    browserChannel = channel;
    socket.addEventListener('open', () => socket.send(JSON.stringify({type: 'hello', key: pairing.key})));
    const handshake = setTimeout(() => { if (!channel.ready) socket.close(); }, 10000);
    socket.addEventListener('message', event => {
        if (browserChannel !== channel) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === 'ready') {
            channel.ready = true;
            clearTimeout(handshake);
            browserChannelDelay = 1500;
            channel.ping = setInterval(() => sendBrowserChannel({type: 'ping'}), 20000);
            publishBrowserOptions();
            publishSyncStatus(false);
            requestBrowserNotes(channel);
        } else if (message.type === 'command') {
            void relayBrowserCommand(channel, message);
        } else if (message.type === 'session-ended' && channel.pairing === syncPairing) {
            void acceptServerSessionEnd(message.sessionId, message.endedAt)?.catch(error => {
                console.warn('Could not end the session in Chrome:', error.message);
            });
        } else if (message.type === 'note' || message.type === 'notes') {
            const sessionId = message.sessionId ?? message.note?.sessionId;
            void receiveBrowserNotes(channel, sessionId, message.notes ?? [message.note]).then(() => {
                if (browserChannel === channel && message.next != null) {
                    sendBrowserChannel({type: 'notes', sessionId, after: message.next});
                }
            }).catch(error => console.warn('Could not show a server note in Observatron:', error.message));
        }
    });
    socket.addEventListener('close', () => {
        clearTimeout(handshake);
        clearInterval(channel.ping);
        if (browserChannel !== channel) return;
        browserChannel = undefined;
        revokeBrowserControl('The connection to Observatron Server closed.');
        browserChannelRetry = setTimeout(() => { browserChannelRetry = undefined; refreshBrowserChannel(); }, browserChannelDelay);
        browserChannelDelay = Math.min(browserChannelDelay * 2, 30000);
    });
}

chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'observatron-mcp-controls' || port.sender?.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return;
    const panel = {port};
    browserControlPanels.add(panel);
    port.onDisconnect.addListener(() => {
        browserControlPanels.delete(panel);
        for (const [id, request] of browserControl?.requests ?? []) {
            if (request.panel !== panel) continue;
            browserControl.requests.delete(id);
            request.result({error: 'The Observatron side panel closed.'});
        }
    });
    port.onMessage.addListener(message => {
        if (message.type === 'page') {
            panel.tabId = message.tabId;
            panel.url = message.pageUrl;
        } else if (message.type === 'result') {
            const request = browserControl?.requests.get(message.id);
            if (request?.panel === panel) {
                browserControl.requests.delete(message.id);
                request.result({error: message.error, result: message.result});
            }
        }
    });
});

chrome.tabs.onActivated.addListener(({tabId, windowId}) => {
    if (browserControl?.windowId === windowId && browserControl.tabId !== tabId) revokeBrowserControl('The active tab changed.');
    void refreshBrowserControl();
});
chrome.windows.onFocusChanged.addListener(windowId => {
    if (windowId === chrome.windows.WINDOW_ID_NONE) return;
    if (browserControl && browserControl.windowId !== windowId) revokeBrowserControl('The active browser window changed.');
    void refreshBrowserControl();
});
chrome.webNavigation.onBeforeNavigate.addListener(({tabId, frameId}) => {
    if (frameId === 0 && browserControl?.tabId === tabId) revokeBrowserControl('The page navigated.');
});
chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
    if (browserControl?.tabId === tabId && changes.url && changes.url !== browserControl.url) revokeBrowserControl('The page URL changed.');
    if (tab.active && (changes.url || changes.status === 'complete')) void refreshBrowserControl();
});
chrome.tabs.onRemoved.addListener(tabId => {
    if (browserControl?.tabId === tabId) revokeBrowserControl('The page closed.');
    void refreshBrowserControl();
});
