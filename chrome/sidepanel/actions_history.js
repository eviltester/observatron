'use strict';

{
    const list = document.getElementById('actions-history-list');
    const empty = document.getElementById('actions-history-empty');
    const panel = document.getElementById('actions-history-panel');
    const pagination = document.getElementById('actions-history-pagination');
    const range = document.getElementById('actions-history-range');
    const newer = document.getElementById('actions-history-newer');
    const older = document.getElementById('actions-history-older');
    const dateFormat = new Intl.DateTimeFormat(undefined, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3
    });
    let offset = 0;
    let refreshTimer;
    let readId = 0;

    function renderActionHistory({entries, total, limit, newerOffset, olderOffset}) {
        empty.hidden = entries.length > 0;
        empty.textContent = limit === 0 ? 'Actions History is turned off in Options.' : 'No recent actions across observed tabs.';
        pagination.hidden = !total;
        range.textContent = `${(offset + 1).toLocaleString()}–${(offset + entries.length).toLocaleString()} of ${total.toLocaleString()}`;
        newer.disabled = newerOffset === null;
        older.disabled = olderOffset === null;
        newer.onclick = () => loadHistory(newerOffset);
        older.onclick = () => loadHistory(olderOffset);
        list.replaceChildren(...entries.map(action => {
            const row = document.createElement('li');
            const heading = document.createElement('div');
            heading.className = 'action-history-heading';
            const label = document.createElement('strong');
            label.textContent = pageActionLabels[action.kind];
            const time = document.createElement('time');
            const date = new Date(action.time);
            time.dateTime = date.toISOString();
            time.textContent = dateFormat.format(date);
            time.title = time.dateTime;
            heading.append(time, label);
            row.append(heading);

            function addDetail(label, value) {
                const line = document.createElement('div');
                const data = document.createElement('code');
                data.textContent = value;
                line.append(`${label} `, data);
                row.append(line);
            }

            addDetail('Page', action.pageUrl);
            if (action.frameUrl) addDetail('Frame', action.frameUrl);
            if (action.drag) {
                for (const [label, value] of actionDragDetails(action)) if (value) addDetail(label, value);
            } else if (action.selectors?.length) addDetail('Locator', action.selectors.join(' → '));
            if (action.input) {
                const {state, value, truncated} = action.input;
                if (state === 'retained') addDetail('Final value', JSON.stringify(value) + (truncated ? ' (truncated)' : ''));
                else addDetail('Value', state === 'omitted' ? 'Sensitive field' : 'Capture turned off');
            }
            if (action.x !== undefined) addDetail('Scroll position', `${action.x}, ${action.y} px`);
            if (action.width !== undefined) addDetail('Viewport', `${action.width} × ${action.height} px`);
            return row;
        }));
    }

    async function loadHistory(pageOffset = offset) {
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
        const id = ++readId;
        offset = pageOffset;
        try {
            const result = await chrome.runtime.sendMessage({method: 'readActionsHistory', offset});
            if (id !== readId) return;
            if (!result || result.error) throw new Error(result?.error || 'History is unavailable.');
            offset = result.offset;
            renderActionHistory(result);
        } catch {
            if (id !== readId) return;
            empty.textContent = 'Could not load Actions History.';
            empty.hidden = false;
        }
    }

    function scheduleRefresh() {
        if (panel.hidden || refreshTimer !== undefined) return;
        refreshTimer = setTimeout(loadHistory, 150);
    }

    new MutationObserver(scheduleRefresh).observe(panel, {attributeFilter: ['hidden']});
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'session' && Object.keys(changes).some(key => key.startsWith(actionsHistoryKeyPrefix))) scheduleRefresh();
        if (area === 'local' && changes.observatron &&
            changes.observatron.oldValue?.actionsHistoryLimit !== changes.observatron.newValue?.actionsHistoryLimit) scheduleRefresh();
    });
}
