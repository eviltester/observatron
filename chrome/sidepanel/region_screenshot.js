'use strict';

let selectingRegion = false;

function selectRegionScreenshot(tab, downloadRegion, signal) {
    return selectPageRegion(tab, selection => sendPanelAction('captureScreenshotRegion', tab, {selection, downloadRegion}), signal);
}

async function selectPageRegion(tab, useRegion, signal) {
    signal?.throwIfAborted();
    if (!tab.active) throw new Error('Activate the target page before capturing a region.');
    if (selectingRegion) throw new Error('Finish or cancel the current region selection first.');
    selectingRegion = true;
    const id = crypto.randomUUID();
    let port;
    let cancelled = false;
    let capturing = false;
    let stopWaiting;
    const cancellation = new Promise(resolve => { stopWaiting = resolve; });

    function cancel() {
        if (capturing) return;
        cancelled = true;
        port?.disconnect();
        stopWaiting();
    }
    function connect(candidate) {
        if (candidate.name !== `observatron-region:${id}` || candidate.sender?.tab?.id !== tab.id) return;
        if (cancelled) candidate.disconnect();
        else port = candidate;
    }
    function onActivated(active) {
        if (active.windowId === tab.windowId && active.tabId !== tab.id) cancel();
    }
    function onNavigation(change) {
        if (change.tabId === tab.id && change.frameId === 0) cancel();
    }
    function onUpdated(tabId, change) {
        if (tabId === tab.id && change.url !== undefined && change.url !== tab.url) cancel();
    }
    function onRemoved(tabId) {
        if (tabId === tab.id) cancel();
    }
    function onEscape(event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
    }
    chrome.runtime.onConnect.addListener(connect);
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.webNavigation.onBeforeNavigate.addListener(onNavigation);
    window.addEventListener('keydown', onEscape, true);
    window.addEventListener('pagehide', cancel);
    signal?.addEventListener('abort', cancel, {once: true});

    try {
        const selecting = async () => {
            const [{documentId} = {}] = await chrome.scripting.executeScript({
                target: {tabId: tab.id}, files: ['javascript/region_selection.js']
            });
            if (cancelled) return;
            if (!documentId) throw new Error('The target page is unavailable.');
            const [{result} = {}] = await chrome.scripting.executeScript({
                target: {tabId: tab.id, documentIds: [documentId]}, args: [tab.url, id],
                func: (url, selectionId) => globalThis.observatronRegionTools.select(url, selectionId)
            });
            if (cancelled || !result) return;
            capturing = true;
            window.removeEventListener('keydown', onEscape, true);
            return useRegion({...result, id, documentId});
        };
        return await Promise.race([selecting(), cancellation]);
    } finally {
        port?.disconnect();
        chrome.runtime.onConnect.removeListener(connect);
        chrome.tabs.onActivated.removeListener(onActivated);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        chrome.webNavigation.onBeforeNavigate.removeListener(onNavigation);
        window.removeEventListener('keydown', onEscape, true);
        window.removeEventListener('pagehide', cancel);
        signal?.removeEventListener('abort', cancel);
        selectingRegion = false;
    }
}
