'use strict';

const noteActivity = (() => {
    const enabled = document.getElementById('note-include-activity');
    const settings = document.getElementById('note-activity-settings');
    const eventCount = document.getElementById('note-activity-events');
    const minutes = document.getElementById('note-activity-minutes');
    const modes = [...settings.querySelectorAll('[name="note-activity-mode"]')];
    const sources = [...settings.querySelectorAll('[name="note-activity-source"]')];
    enabled.addEventListener('change', () => { settings.hidden = !enabled.checked; });

    function readSettings() {
        return {enabled: enabled.checked, mode: modes.find(input => input.checked).value,
            eventCount: eventCount.value, minutes: minutes.value,
            sources: sources.filter(input => input.checked).map(input => input.value)};
    }

    const defaults = readSettings();

    function restore({enabled: active, mode, eventCount: count, minutes: range, sources: selected} = defaults) {
        enabled.checked = active;
        settings.hidden = !active;
        for (const input of modes) input.checked = input.value === mode;
        eventCount.value = count;
        minutes.value = range;
        for (const input of sources) input.checked = selected.includes(input.value);
    }

    function readRequest() {
        if (!enabled.checked) return;
        const {mode, sources} = readSettings();
        const amount = (mode === 'events' ? eventCount : minutes).valueAsNumber;
        if (mode === 'events' && (!Number.isSafeInteger(amount) || amount < 1)) {
            eventCount.focus();
            throw new Error('Enter a whole number of events greater than zero.');
        }
        if (mode === 'time' && (!Number.isFinite(amount) || amount <= 0)) {
            minutes.focus();
            throw new Error('Enter a time range greater than zero minutes.');
        }
        if (!sources.length) throw new Error('Select at least one type of recent activity.');
        return {mode, amount, sources};
    }

    return {readSettings, restore, readRequest};
})();

function recentActivityLines(activity) {
    if (!Array.isArray(activity?.events)) return [];
    return activity.events.flatMap(event => {
        if (!Number.isFinite(event?.time) || Math.abs(event.time) > 8.64e15 || !Object.hasOwn(recentActivitySources, event.source)) return [];
        return [[new Date(event.time).toISOString(), recentActivitySources[event.source],
            event.source === 'user' ? pageActionLabels[event.kind] : event.label,
            event.pageUrl && `Page ${event.pageUrl}`, event.frameUrl && `Frame ${event.frameUrl}`,
            !event.drag && Array.isArray(event.selectors) && event.selectors.length && `Locator ${event.selectors.join(' → ')}`,
            ...actionDragDetails(event).map(([label, value]) => value && `${label} ${value}`),
            Number.isFinite(event.x) && `Scroll ${event.x}, ${event.y} px`,
            Number.isFinite(event.width) && `Viewport ${event.width} × ${event.height} px`,
            event.resourceUrl && `Resource ${event.resourceUrl}`, event.detail].filter(Boolean).join(' · ')];
    });
}

function renderRecentActivity(activity) {
    if (!Array.isArray(activity?.events) || !activity.events.length) return;
    const details = document.createElement('details');
    details.className = 'recent-note-activity';
    const summary = document.createElement('summary');
    summary.textContent = `Recent activity (${activity.events.length})`;
    const timeline = document.createElement('pre');
    timeline.textContent = recentActivityLines(activity).join('\n');
    details.append(summary, timeline);
    return details;
}
