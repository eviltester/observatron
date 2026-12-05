'use strict';

const actionsHistoryPageSize = 50;
let actionsHistoryOperation = Promise.resolve();
let actionsHistoryKeys;
let actionsHistorySequence = 0;
const pageActionKinds = new Set(['click', 'double-click', 'drag', 'input', 'input-change', 'scroll', 'resize']);

function withActionsHistory(edit) {
    const operation = actionsHistoryOperation.then(async () => {
        if (!actionsHistoryKeys) {
            const storage = chrome.storage.session;
            const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get());
            actionsHistoryKeys = keys.filter(key => key.startsWith(actionsHistoryKeyPrefix)).sort();
            for (const key of actionsHistoryKeys) {
                actionsHistorySequence = Math.max(actionsHistorySequence, Number.parseInt(key.split(':').at(-1), 36));
            }
        }
        return edit(actionsHistoryKeys);
    });
    actionsHistoryOperation = operation.catch(() => {});
    return operation;
}

function actionsHistoryBudget() {
    // Leave room for a monitor or report to write before the history can react to the storage change.
    return Math.floor(chrome.storage.session.QUOTA_BYTES * 0.9);
}

async function discardOldestActions(keys, count) {
    if (!count) return;
    await chrome.storage.session.remove(keys.slice(0, count));
    keys.splice(0, count);
}

async function discardActionsForSpace(keys, neededBytes) {
    if (!keys.length || neededBytes <= 0) return;
    const bytesFor = count => chrome.storage.session.getBytesInUse(keys.slice(0, count));
    let low = 0;
    let high = 1;
    while (high < keys.length && await bytesFor(high) < neededBytes) {
        low = high;
        high = Math.min(high * 2, keys.length);
    }
    while (high - low > 1) {
        const middle = Math.floor((high + low) / 2);
        if (await bytesFor(middle) >= neededBytes) high = middle;
        else low = middle;
    }
    await discardOldestActions(keys, high);
}

async function enforceActionsHistoryLimit(keys, limit) {
    if (limit !== null) await discardOldestActions(keys, Math.max(0, keys.length - limit));
    if (keys.length) {
        const used = await chrome.storage.session.getBytesInUse();
        await discardActionsForSpace(keys, used - actionsHistoryBudget());
    }
}

function actionKeyIndex(keys, key) {
    let low = 0;
    let high = keys.length;
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (keys[middle] < key) low = middle + 1;
        else high = middle;
    }
    return low;
}

function actionTimeKey(time) {
    const milliseconds = Math.floor(time);
    const fraction = BigInt(Math.floor((time - milliseconds) * 1000));
    const micros = (BigInt(milliseconds) + 8_640_000_000_000_000n) * 1000n + fraction;
    return `${actionsHistoryKeyPrefix}${micros.toString(36).padStart(13, '0')}:`;
}

async function storeActions(keys, records) {
    try {
        await chrome.storage.session.set(Object.fromEntries(records));
    } catch (error) {
        if (!/quota/i.test(error.message)) throw error;
        if (records.length > 1) {
            // A concurrent write may have occupied the reserve. Retry smaller batches in time order.
            const middle = Math.floor(records.length / 2);
            await storeActions(keys, records.slice(0, middle));
            await storeActions(keys, records.slice(middle));
        } else if (keys.length && records[0][0] > keys[0]) {
            await discardOldestActions(keys, 1);
            await storeActions(keys, records);
        }
        return;
    }
    for (const [key] of records) keys.splice(actionKeyIndex(keys, key), 0, key);
}

function validActionSelectors(selectors) {
    return Array.isArray(selectors) && selectors.length > 0 && selectors.length <= 8 &&
        selectors.every(selector => typeof selector === 'string' && selector.length > 0 && selector.length <= 256);
}

async function recordActionsHistory(entries, sender) {
    const tabId = sender.tab?.id;
    if (!Number.isInteger(tabId) || tabId < 0 || !Number.isInteger(sender.frameId) ||
        !Array.isArray(entries) || !entries.length) return;

    const tabUrl = sender.tab.pendingUrl || sender.tab.url;
    const mainFrame = sender.frameId === 0;
    const sync = globalThis.observatronSync;
    const target = sync?.target(tabUrl);
    if ((!target && actionsHistoryLimit(options.actionsHistoryLimit) === 0) || !isPageInObservedScope(tabUrl, options) ||
        (mainFrame && !isPageInObservedScope(sender.url, options))) return;

    const actions = entries.flatMap(entry => {
        if (!pageActionKinds.has(entry?.kind) || !Number.isFinite(entry.time) ||
            Math.abs(entry.time) > 8.64e15 || typeof entry.url !== 'string') return [];
        const url = entry.url.length > 2048 ? `${entry.url.slice(0, 2048)}…` : entry.url;
        const action = {tabId, kind: entry.kind, time: entry.time,
            pageUrl: mainFrame ? url : (sender.tab.url || tabUrl).slice(0, 2048)};
        if (!mainFrame) Object.assign(action, {frameUrl: url, frameId: sender.frameId});
        const {selectors, x, y, width, height} = entry;
        if (validActionSelectors(selectors)) action.selectors = selectors;
        if (entry.kind === 'input-change') {
            const {state, value, truncated} = entry.input ?? {};
            if (state === 'omitted') action.input = {state};
            else if (state !== 'retained' || options.captureActionInputValues !== true) action.input = {state: 'disabled'};
            else if (typeof value === 'boolean') action.input = {state, value};
            else if (typeof value === 'string') {
                action.input = {state, value: globalThis.observatronSyncRedaction.syncRedactText(value.slice(0, 2048)),
                    truncated: truncated === true || value.length > 2048};
            }
        }
        if (entry.kind === 'drag') {
            const {start, end, targetSelectors, cancelled} = entry.drag ?? {};
            if (![start, end].every(point => Number.isFinite(point?.x) && Number.isFinite(point?.y))) return [];
            action.drag = {start: {x: start.x, y: start.y}, end: {x: end.x, y: end.y}};
            if (validActionSelectors(targetSelectors)) action.drag.targetSelectors = targetSelectors;
            if (cancelled === true) action.drag.cancelled = true;
        }
        if (entry.kind === 'scroll' && Number.isFinite(x) && Number.isFinite(y)) Object.assign(action, {x, y});
        if (entry.kind === 'resize' && Number.isFinite(width) && Number.isFinite(height)) Object.assign(action, {width, height});
        return [action];
    });
    if (!actions.length) return;
    if (target) for (const action of actions) {
        if (action.time >= target.since) void sync.record('action', action, {tabId, time: action.time}, target);
    }

    await withActionsHistory(async keys => {
        const limit = actionsHistoryLimit(options.actionsHistoryLimit);
        if (limit === 0) return;
        const records = actions.map(action => {
            const sequence = (++actionsHistorySequence).toString(36).padStart(8, '0');
            return [`${actionTimeKey(action.time)}${sequence}`, JSON.stringify(action)];
        }).sort(([left], [right]) => left < right ? -1 : 1);
        await storeActions(keys, records);
        await enforceActionsHistoryLimit(keys, limit);
    });
}

function trimActionsHistory(clear = false) {
    return withActionsHistory(keys => enforceActionsHistoryLimit(keys, clear ? 0 : actionsHistoryLimit(options.actionsHistoryLimit)));
}

async function loadPageActions(keys) {
    if (!keys.length) return [];
    const values = await chrome.storage.session.get(keys);
    return keys.filter(key => Object.hasOwn(values, key)).map(key => JSON.parse(values[key]));
}

function readRecentPageActions({since, until, count}) {
    return withActionsHistory(keys => {
        if (actionsHistoryLimit(options.actionsHistoryLimit) === 0) return [];
        const end = actionKeyIndex(keys, actionTimeKey(until));
        const start = since === undefined ? Math.max(0, end - count) : actionKeyIndex(keys, actionTimeKey(since));
        return loadPageActions(keys.slice(start, end));
    });
}

function readActionsHistory(offset, summary) {
    return withActionsHistory(async keys => {
        const storage = chrome.storage.session;
        const limit = actionsHistoryLimit(options.actionsHistoryLimit);
        const total = limit === 0 ? 0 : keys.length;
        if (summary) {
            const [used, historyBytes] = await Promise.all([
                storage.getBytesInUse(), total ? storage.getBytesInUse(keys) : 0
            ]);
            const remainingBytes = Math.max(0, actionsHistoryBudget() - used);
            let estimatedCapacity = remainingBytes ? null : total;
            if (historyBytes) estimatedCapacity = total + Math.floor(remainingBytes / (historyBytes / total));
            return {limit, total, used, historyBytes, quota: storage.QUOTA_BYTES, estimatedCapacity};
        }

        const lastPage = Math.floor(Math.max(0, total - 1) / actionsHistoryPageSize) * actionsHistoryPageSize;
        const start = Number.isInteger(offset) ? Math.min(Math.max(0, offset), lastPage) : 0;
        const end = total - start;
        const pageKeys = keys.slice(Math.max(0, end - actionsHistoryPageSize), end).reverse();
        return {limit, total, offset: start, entries: await loadPageActions(pageKeys),
            newerOffset: start > 0 ? Math.max(0, start - actionsHistoryPageSize) : null,
            olderOffset: start < lastPage ? start + actionsHistoryPageSize : null};
    });
}
