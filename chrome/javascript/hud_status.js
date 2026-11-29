'use strict';

const hudReads = new Map();

async function setHudVisibility(tabId, visible) {
    const key = hudVisibilityKey(tabId);
    if (visible) {
        await chrome.scripting.executeScript({target: {tabId}, files: ['javascript/observatron_hud.js']});
        await showSidePanel();
        await chrome.storage.session.set({[key]: true});
    } else {
        await chrome.storage.session.remove(key);
    }
    notifyHud(tabId, 'observatronHudVisibilityChanged');
}

function readHud(tabId, url, allowed = true) {
    const pending = (hudReads.get(tabId) || Promise.resolve()).catch(() => {}).then(() => readHudState(tabId, url, allowed));
    hudReads.set(tabId, pending);
    return pending.finally(() => {
        if (hudReads.get(tabId) === pending) hudReads.delete(tabId);
    });
}

async function readHudState(tabId, url, allowed) {
    const key = hudVisibilityKey(tabId);
    const positionKey = hudPositionKey(tabId);
    const countsKey = hudCountsKey(tabId);
    const state = await chrome.storage.session.get([key, positionKey, countsKey]);
    if (!state[key]) return {visible: false};
    const snapshot = await getHudStatus(tabId, url);
    const previous = state[countsKey] || {};
    const counts = {...Object.fromEntries(Object.entries(snapshot).filter(([, report]) => Number.isInteger(report?.count))
        .map(([name, report]) => [name, report.count])), autoNotes: snapshot.autoNotes, axeManual: snapshot.axe.needsReview};
    const next = Object.fromEntries(Object.entries(counts).map(([name, count]) => {
        const last = previous[name];
        const index = !last ? -1 : last.count === count ? last.index : (last.index + 1) % captureResultColors.length;
        return [name, {count, index}];
    }));
    if (Object.entries(next).some(([name, entry]) => previous[name]?.count !== entry.count)) {
        await chrome.storage.session.set({[countsKey]: next});
    }
    const colors = Object.fromEntries(Object.entries(next).map(([name, entry]) => [name, captureResultColors[entry.index] || '']));
    return {visible: true, allowed, position: state[positionKey], snapshot, colors};
}

async function saveHudPosition(tabId, {left, top} = {}) {
    if (![left, top].every(value => Number.isFinite(value) && value >= 0)) throw new Error('Invalid HUD position.');
    await chrome.storage.session.set({[hudPositionKey(tabId)]: {left, top}});
    notifyHud(tabId, 'observatronHudVisibilityChanged');
}

function notifyHudAfterReportChanges(changes) {
    const tabs = new Set();
    for (const key of Object.keys(changes)) {
        const match = /^observatron-(?:capture|accessibility|html-comments|broken-links|broken-images):(\d+)(?::notes)?$/.exec(key);
        if (match) tabs.add(Number(match[1]));
    }
    for (const tabId of tabs) notifyHud(tabId);
}

function notifyHud(tabId, method = 'observatronHudChanged') {
    void chrome.tabs.sendMessage(tabId, {method}, {frameId: 0}).catch(() => {});
}

function isHudPage(sender) {
    return sender.frameId === 0 && Number.isInteger(sender.tab?.id) && /^https?:\/\//i.test(sender.url || '');
}

function openHudDestination(tabId, destination) {
    // Call open immediately to keep the user gesture from the HUD button.
    return chrome.sidePanel.open({tabId}).then(() => chrome.storage.session.set({
        [hudDestinationKey(tabId)]: {destination, id: crypto.randomUUID()}
    }));
}

async function getHudStatus(tabId, url) {
    const captureKey = captureReportKey(tabId);
    const axeKey = accessibilityReportKey(tabId);
    const commentsKey = htmlCommentsReportKey(tabId);
    const keys = [captureKey, axeKey, commentsKey, brokenAssetReportKey(tabId, 'Link'), brokenAssetReportKey(tabId, 'Image'),
        reviewNotesActivityKey(axeKey), reviewNotesActivityKey(commentsKey)];
    const [reports, {observatron_notes = []}] = await Promise.all([
        chrome.storage.session.get(keys), chrome.storage.local.get('observatron_notes')
    ]);
    const current = key => reports[key]?.url === url ? reports[key] : undefined;
    const axe = current(axeKey);
    const layouts = axe?.viewports ?? (axe ? [axe] : []);
    const broken = assetType => {
        const report = current(brokenAssetReportKey(tabId, assetType));
        return {count: report?.findings?.length ?? 0, running: Boolean(report?.running)};
    };
    const monitor = kind => {
        const report = reports[captureKey]?.[kind];
        return {count: report?.total ?? 0, running: Boolean(report?.running)};
    };
    return {
        observing: isTabOnEngagedDomain(url),
        axe: {
            count: layouts.reduce((total, layout) => total + (layout.violations?.length ?? 0), 0),
            needsReview: layouts.reduce((total, layout) => total + (layout.needsReview?.length ?? 0), 0),
            running: Boolean(axe?.running || current(reviewNotesActivityKey(axeKey)))
        },
        comments: {count: current(commentsKey)?.comments?.length ?? 0,
            running: Boolean(current(commentsKey)?.running || current(reviewNotesActivityKey(commentsKey)))},
        links: broken('Link'),
        images: broken('Image'),
        traffic: monitor('traffic'),
        networkErrors: monitor('network-errors'),
        console: monitor('console'),
        autoNotes: observatron_notes.filter(note => typeof note?.type === 'string' && note.type.toLowerCase() === 'autonote').length
    };
}
