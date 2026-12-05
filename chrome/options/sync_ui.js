'use strict';

let localServerStatus = {};
const localServerListeners = new Set();
const defaultSyncDashboard = 'http://127.0.0.1:37685';

function showLocalServerStatus(status) {
    localServerStatus = status ?? {};
    for (const listener of localServerListeners) listener(localServerStatus);
}

function watchLocalServerStatus(listener) {
    localServerListeners.add(listener);
    listener(localServerStatus);
}

async function sendLocalServerAction(action = 'status', details = {}) {
    const response = await chrome.runtime.sendMessage({method: 'observatronSync', action, ...details});
    if (!response?.success) throw new Error(response?.error || 'Observatron could not contact the sync worker.');
    showLocalServerStatus(response.status);
    return response.status;
}

function localServerStatusText({paired, connection, pending, error, currentSession, state, proxy}, canOpenNewSession = false) {
    if (!paired) return 'Server not paired';
    if (!currentSession || state === 'finished') {
        const instruction = canOpenNewSession ? 'Select New synced session to begin.' : 'Use New Session on the Observatron tab to begin syncing.';
        return [state === 'finished' ? 'Session syncing finished.' : 'No session is open.', instruction,
            connection === 'offline' && 'Server offline', error].filter(Boolean).join(' ');
    }
    const label = {recording: 'Session syncing is on', paused: 'Session syncing paused', finished: 'Session syncing finished'}[state]
        ?? 'Session syncing is off';
    const status = connection === 'online' ? (pending ? pending + ' pending' : 'Up to date') : 'Server offline';
    const proxyStatus = proxy?.enabled && (proxy.state === 'capturing' ? 'mitmproxy capturing' : proxy.state === 'error' ? 'mitmproxy unavailable' : '');
    return [label, currentSession.name, status, proxyStatus, error].filter(Boolean).join(' · ');
}

async function openLocalServer(address = localServerStatus.origin || defaultSyncDashboard) {
    const url = new URL(address);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) throw new Error('Enter a local address such as http://127.0.0.1:37685.');
    return chrome.tabs.create({url: url.origin});
}

function syncFeedback(element, message = '') {
    element.textContent = message;
    element.hidden = !message;
}

function configureSyncControls(container) {
    const status = container.querySelector('[data-sync-status]');
    const bodies = container.querySelector('[data-sync-bodies]');
    const eventFiles = container.querySelector('[data-sync-event-files]');
    const saveEventFiles = eventFiles.querySelector('input');
    const errorMessage = container.querySelector('[data-sync-error]');
    const feedback = container.querySelector('[data-sync-feedback]');
    const newSession = container.querySelector('[data-new-sync-session]');
    const canOpenNewSession = Boolean(newSession && typeof showPanelView === 'function');
    const controls = [...container.querySelectorAll('[data-sync-control]')];
    let busy = false;
    let sessionId;
    function render(current) {
        if (container.hasAttribute('data-paired-only')) container.hidden = !current.paired;
        status.textContent = localServerStatusText(current, canOpenNewSession);
        status.toggleAttribute('data-sync-active', current.state === 'recording');
        bodies.hidden = !current.canStart || Boolean(current.state);
        if (sessionId !== current.currentSession?.id) {
            sessionId = current.currentSession?.id;
            saveEventFiles.checked = false;
        }
        eventFiles.hidden = !current.currentSession || (!current.canStart && !current.state);
        saveEventFiles.disabled = busy || !current.paired || !current.currentSession;
        if (!busy && current.state) saveEventFiles.checked = current.saveEventFiles === true;
        const available = {start: current.canStart, pause: current.state === 'recording',
            finish: ['recording', 'paused'].includes(current.state), retry: current.paired};
        const needsNewSession = current.paired && (!current.currentSession || current.state === 'finished');
        if (newSession) { newSession.hidden = !canOpenNewSession || !needsNewSession; newSession.disabled = busy; }
        for (const button of controls) {
            if (button.dataset.syncControl === 'start') button.hidden = needsNewSession;
            button.disabled = busy || !current.paired || !available[button.dataset.syncControl];
        }
    }
    watchLocalServerStatus(render);
    if (canOpenNewSession) newSession.addEventListener('click', async () => {
        if (await showPanelView('observatron-tab')) document.getElementById('newSession').click();
    });
    for (const button of controls) button.addEventListener('click', async () => {
        const action = button.dataset.syncControl;
        const previousPending = localServerStatus.pending;
        busy = true;
        render(localServerStatus);
        syncFeedback(errorMessage);
        if (feedback) syncFeedback(feedback, action === 'retry' ? 'Checking the server and retrying uploads…' : '');
        try {
            const current = await sendLocalServerAction(action, {
                sessionId: localServerStatus.currentSession?.id, captureBodies: bodies.querySelector('input').checked,
                saveEventFiles: saveEventFiles.checked
            });
            if (feedback && action === 'retry') {
                if (current.connection !== 'online') throw new Error(current.error || 'Observatron could not connect to the server.');
                syncFeedback(feedback, current.pending ? `${current.pending} uploads still waiting.` : previousPending
                    ? 'Pending uploads have been sent.' : 'Server connected. No uploads are waiting.');
            }
        } catch (error) { if (feedback) syncFeedback(feedback); syncFeedback(errorMessage, error.message); }
        finally {
            busy = false;
            render(localServerStatus);
        }
    });
    saveEventFiles.addEventListener('change', async () => {
        if (!localServerStatus.state || busy) return;
        busy = true;
        render(localServerStatus);
        syncFeedback(errorMessage);
        try {
            await sendLocalServerAction('event-files', {sessionId, saveEventFiles: saveEventFiles.checked});
        } catch (error) { syncFeedback(errorMessage, error.message); }
        finally { busy = false; render(localServerStatus); }
    });
}

function configureLocalServerUi(container) {
    const form = container.querySelector('.local-server-form');
    const address = container.querySelector('#local-server-address');
    const key = container.querySelector('#local-server-key');
    const pairError = container.querySelector('[data-pair-error]');
    const pairStatus = container.querySelector('[data-pair-status]');
    const mcpControls = form.querySelector('#local-server-mcp-controls');
    const mcpStatus = container.querySelector('[data-mcp-control-status]');
    const submit = form.querySelector('button[type="submit"]');
    const open = container.querySelector('[data-open-dashboard]');
    const prompt = container.querySelector('#pair-session-prompt');
    const promptSummary = prompt.querySelector('#pair-session-summary');
    const promptBodies = prompt.querySelector('[data-prompt-bodies]');
    const promptFiles = prompt.querySelector('[data-prompt-event-files]');
    const promptError = prompt.querySelector('[data-prompt-error]');
    const confirm = prompt.querySelector('[data-confirm-sync]');
    const dismiss = prompt.querySelector('[type="submit"]');
    const group = container.closest('details');
    let promptedSessionId;
    let previousOrigin;
    let pairingBusy = false;
    configureSyncControls(container.querySelector('[data-session-sync-controls]'));
    configureProxySettings(container.querySelector('[data-proxy-settings]'));

    watchLocalServerStatus(current => {
        if (current.origin) {
            if (!previousOrigin || address.value === previousOrigin) address.value = current.origin;
            if (!previousOrigin) group.open = true;
        }
        previousOrigin = current.origin;
        if (current.paired === undefined) return;
        syncFeedback(pairStatus, current.paired
            ? 'Paired with ' + current.origin + ' · ' + (current.connection === 'online' ? 'Server connected' : 'Server offline')
            : 'Server not paired.');
        pairStatus.toggleAttribute('data-sync-active', current.paired);
        if (!pairingBusy && current.paired) mcpControls.checked = current.mcpControlsEnabled === true;
        syncFeedback(mcpStatus, current.paired && current.mcpControlsEnabled
            ? current.mcpControlsReady ? 'MCP controls are ready on the active monitored tab.' : 'MCP controls are enabled. Open a monitored tab and keep the server running.'
            : '');
    });
    open.addEventListener('click', async () => {
        syncFeedback(pairError);
        try { await openLocalServer(address.value.trim()); }
        catch (error) { syncFeedback(pairError, error instanceof TypeError ? 'Enter the local server address.' : error.message); }
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        pairingBusy = submit.disabled = mcpControls.disabled = true;
        syncFeedback(pairError);
        try {
            const current = await sendLocalServerAction('pair', {origin: address.value.trim(), key: key.value.trim(),
                enableMcpControls: mcpControls.checked});
            key.value = '';
            if (current.canStart) {
                promptedSessionId = current.currentSession.id;
                const name = current.currentSession.name;
                promptSummary.textContent = current.state === 'paused'
                    ? 'Continue syncing ' + name + '?'
                    : 'Send saved notes and capture new activity for ' + name + '?';
                promptBodies.hidden = current.state === 'paused';
                promptFiles.hidden = current.state === 'paused';
                promptBodies.querySelector('input').checked = true;
                promptFiles.querySelector('input').checked = false;
                syncFeedback(promptError);
                prompt.showModal();
            }
        } catch (error) { syncFeedback(pairError, error.message); }
        finally { pairingBusy = submit.disabled = mcpControls.disabled = false; }
    });
    mcpControls.addEventListener('change', async () => {
        if (!localServerStatus.paired) return;
        pairingBusy = submit.disabled = mcpControls.disabled = true;
        syncFeedback(pairError);
        try { await sendLocalServerAction('mcp-controls', {enabled: mcpControls.checked}); }
        catch (error) { syncFeedback(pairError, error.message); }
        finally {
            pairingBusy = submit.disabled = mcpControls.disabled = false;
            mcpControls.checked = localServerStatus.mcpControlsEnabled === true;
        }
    });
    prompt.addEventListener('cancel', event => { if (confirm.disabled) event.preventDefault(); });
    confirm.addEventListener('click', async () => {
        confirm.disabled = dismiss.disabled = true;
        syncFeedback(promptError);
        try {
            await sendLocalServerAction('start', {
                sessionId: promptedSessionId, captureBodies: promptBodies.querySelector('input').checked,
                saveEventFiles: promptFiles.querySelector('input').checked
            });
            prompt.close();
        } catch (error) { syncFeedback(promptError, error.message); }
        finally { confirm.disabled = dismiss.disabled = false; }
    });
}

function configureProxySettings(form) {
    const {enabled, mode, sendChromeTraffic} = form.elements;
    const details = form.querySelector('[data-proxy-mode]');
    const status = form.querySelector('[data-proxy-status]');
    const feedback = form.querySelector('[data-proxy-error]');
    const button = form.querySelector('button[type="submit"]');
    let editing = false;
    function show(current) {
        const proxy = current.proxy;
        if (!proxy) return;
        if (!editing) {
            enabled.checked = proxy.enabled;
            mode.value = proxy.mode;
            sendChromeTraffic.checked = proxy.sendChromeTraffic;
        }
        details.hidden = !enabled.checked;
        const description = proxy.state === 'capturing'
            ? (proxy.mode === 'live' ? 'Collecting traffic live' : 'Capturing traffic for import when capture stops') + ' · ' +
                (proxy.count ?? 0) + ' requests'
            : proxy.state === 'complete' ? (proxy.count ?? 0) + ' proxy requests saved'
                : proxy.enabled ? 'mitmproxy starts when session syncing is on.' : 'Observatron sends traffic captured in observed tabs.';
        status.textContent = proxy.message || description;
    }
    watchLocalServerStatus(show);
    form.addEventListener('input', () => {
        editing = true;
        details.hidden = !enabled.checked;
        syncFeedback(feedback);
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        button.disabled = true;
        syncFeedback(feedback);
        try {
            const updated = await sendLocalServerAction('proxy', {
                enabled: enabled.checked, mode: mode.value, sendChromeTraffic: sendChromeTraffic.checked
            });
            editing = false;
            show(updated);
            if (updated.proxy?.state === 'error') syncFeedback(feedback, updated.proxy.message);
        } catch (error) { syncFeedback(feedback, error.message); }
        finally { button.disabled = false; }
    });
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.observatronSyncStatus) showLocalServerStatus(changes.observatronSyncStatus.newValue);
});
document.addEventListener('DOMContentLoaded', () => {
    for (const container of document.querySelectorAll('[data-session-sync-controls][data-paired-only]')) {
        configureSyncControls(container);
    }
    void sendLocalServerAction().catch(() => {});
});
