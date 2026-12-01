'use strict';

if (panelInspectedTabId === undefined) {
    let controlPort;
    const commands = new Map();

    function announcePage(tab) {
        controlPort?.postMessage({type: 'page', tabId: tab?.id, pageUrl: tab?.url});
    }

    function disconnect() {
        const port = controlPort;
        controlPort = undefined;
        for (const command of commands.values()) command.abort(new Error('MCP controls were disconnected.'));
        commands.clear();
        port?.disconnect();
    }

    function refreshControlPort(current) {
        if (!current.mcpControlsEnabled) { disconnect(); return; }
        if (controlPort) return;
        let port;
        try { port = chrome.runtime.connect({name: 'observatron-mcp-controls'}); }
        catch { return; }
        controlPort = port;
        port.onMessage.addListener(message => {
            if (controlPort !== port) return;
            if (message.type === 'cancel') {
                commands.get(message.id)?.abort(new Error('The active page or MCP controls changed.'));
            }
            if (message.type === 'command') {
                const command = new AbortController();
                commands.set(message.id, command);
                const reply = response => {
                    commands.delete(message.id);
                    if (controlPort === port) port.postMessage({type: 'result', id: message.id, ...response});
                };
                const actionSignal = AbortSignal.any([command.signal, AbortSignal.timeout(115000)]);
                void runMcpBrowserAction(message, actionSignal).then(result => reply({result}), error => reply({error: error.message}));
            }
        });
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (controlPort === port) disconnect();
        });
        announcePage(shownPanelTab);
    }

    panelTargetObservers.add(announcePage);
    watchLocalServerStatus(refreshControlPort);
}

async function runMcpBrowserAction({action, args, tabId, pageUrl, documentId}, signal) {
    signal.throwIfAborted();
    const tab = await requireObservedPanelTarget();
    const frame = await chrome.webNavigation.getFrame({tabId: tab.id, frameId: 0});
    if (!tab.active || tab.id !== tabId || tab.url !== pageUrl || frame?.documentId !== documentId) {
        throw new Error('The active page changed. List browser controls again.');
    }
    signal.throwIfAborted();
    const readElement = args?.elementSource === 'devtools' ? selectedElementForPanel : activeElementForPanel;
    switch (action) {
        case 'take_screenshot': return sendPanelAction('takeScreenshot', tab);
        case 'take_element_screenshot': {
            const element = await readElement(tab);
            signal.throwIfAborted();
            return sendPanelAction('takeElementScreenshot', tab, {element});
        }
        case 'save_page': return sendPanelAction('savePage', tab);
        case 'capture_region': {
            const result = await selectRegionScreenshot(tab, true, signal);
            if (!result) throw new Error('Region selection was cancelled.');
            return result;
        }
        case 'start_region_recording': return mcpVideoControls.start(tab, args.saveWithNote, undefined, signal);
        case 'start_element_recording': return mcpVideoControls.start(tab, args.saveWithNote, readElement, signal);
        case 'stop_recording': return mcpVideoControls.stop(tab);
        case 'review_accessibility': return checkAccessibility(false, tab);
        case 'review_responsive_accessibility': return checkAccessibility(true, tab);
        case 'review_html_comments': return runHtmlCommentsReview(tab, documentId);
        case 'review_performance': return runPagePerformanceReview(tab, documentId);
        case 'review_html_validation': return runPanelCodeAudits.get('html-validation')(tab);
        case 'review_javascript_compatibility': return runPanelCodeAudits.get('compatibility')(tab);
        case 'review_broken_links':
        case 'review_broken_images':
            await sendPanelAction('startBrokenAssetReview', tab, {assetType: action === 'review_broken_links' ? 'Link' : 'Image'});
            return {state: 'review_started'};
        case 'start_monitor':
        case 'stop_monitor':
        case 'clear_monitor': return runPanelMonitorAction(tab, args.monitor, action.split('_')[0], args.trafficRules);
        case 'show_hud':
        case 'hide_hud': return sendPanelAction('setObservatronHudVisibility', tab, {visible: action === 'show_hud'});
        case 'start_observing':
        case 'stop_observing': return sendPanelAction('changeObservation', tab, {action: action === 'start_observing' ? 'start' : 'stop'});
        default: throw new Error('This browser action is unavailable.');
    }
}
