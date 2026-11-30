'use strict';

async function readRecentMonitorEvents(sources) {
    if (!sources.length) return [];
    const storage = chrome.storage.session;
    const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get());
    const reportKeys = keys.filter(key => key.startsWith(captureReportPrefix));
    const reports = reportKeys.length ? await storage.get(reportKeys) : {};
    for (const session of captureSessions.values()) {
        if (!session.closed && session.report) reports[captureReportKey(session.tabId)] = session.report;
    }
    return Object.values(reports).flatMap(report => sources.flatMap(source => {
        const monitor = report[source];
        return [...(monitor?.items ?? []).map(item => recentMonitorEvent(source, item)), ...(monitor?.recentAutoNotes ?? [])];
    }));
}

async function collectRecentActivity({mode, amount, sources}, capturedAt = Date.now()) {
    if (!Array.isArray(sources) || !sources.length ||
        !sources.every(source => Object.hasOwn(recentActivitySources, source))) throw new Error('Select activity to include.');
    if (mode === 'events' ? !Number.isSafeInteger(amount) || amount < 1
        : mode !== 'time' || !Number.isFinite(amount) || amount <= 0) {
        throw new Error('Enter a positive number of events or minutes.');
    }
    const selected = [...new Set(sources)];
    const since = mode === 'time' ? Math.max(-8.64e15, capturedAt - amount * 60_000) : undefined;
    const until = capturedAt + 1;
    const [actions, monitored] = await Promise.all([
        selected.includes('user') ? readRecentPageActions({since, until, count: amount}) : [],
        readRecentMonitorEvents(selected.filter(source => source !== 'user'))
    ]);
    const events = [...actions.map(action => ({source: 'user', ...action})), ...monitored]
        .filter(event => Number.isFinite(event.time) && event.time < until && (since === undefined || event.time >= since))
        .sort((a, b) => a.time - b.time);
    return {mode, amount, sources: selected, capturedAt: new Date(capturedAt).toISOString(),
        events: mode === 'events' ? events.slice(-amount) : events};
}
