const matchWindowMs = 500;
// Fragments are browser-side only. Preserve the case and order of the path and query.
const matchUrl = "substr(url, 1, instr(url || '#', '#') - 1)";
const proxySource = "json_extract(data, '$.source') IS 'mitmproxy'";
const chromeSource = "json_extract(data, '$.source') IS NOT 'mitmproxy'";
const chromeCandidate = `${chromeSource} AND tab IS NOT NULL
    AND json_extract(data, '$.fromDiskCache') IS NOT 1
    AND json_extract(data, '$.fromServiceWorker') IS NOT 1`;

function combineCaptures(chrome, proxy) {
    const data = {...chrome.data, ...proxy.data};
    for (const field of ['requestBody', 'responseBody']) {
        if (typeof proxy.data[field]?.text !== 'string' && typeof chrome.data[field]?.text === 'string') {
            data[field] = chrome.data[field];
        }
    }
    return {...chrome, data, title: proxy.data.status === undefined ? chrome.title : proxy.title,
        match: {chromeId: chrome.id, proxyId: proxy.id, differenceMs: Math.round(Math.abs(chrome.time - proxy.time))}};
}

export function createMatchedTraffic(db, publicEvent) {
    db.exec(`CREATE INDEX IF NOT EXISTS request_matching ON events (session_id, ${matchUrl}, time) WHERE kind = 'request'`);
    const peers = filter => db.prepare(`SELECT * FROM events WHERE kind = 'request' AND ${filter}
        AND session_id = ? AND ${matchUrl} = ? AND time BETWEEN ? AND ?
        AND json_extract(data, '$.method') = ? LIMIT 2`);
    const findProxy = peers(proxySource);
    const findChrome = peers(chromeCandidate);

    function counterpart(row, event, proxy) {
        const url = row.url?.split('#', 1)[0];
        const {method, fromDiskCache, fromServiceWorker} = event.data;
        if (!url || typeof method !== 'string' || !method || (!proxy && (!row.tab || fromDiskCache || fromServiceWorker))) return;
        const bounds = time => [time - matchWindowMs, time + matchWindowMs, method];
        const others = (proxy ? findChrome : findProxy).all(row.session_id, url, ...bounds(row.time));
        if (others.length !== 1) return;
        const [other] = others;
        const reverse = (proxy ? findProxy : findChrome).all(row.session_id, url, ...bounds(other.time));
        if (reverse.length !== 1 || reverse[0].rowid !== row.rowid) return;
        const matched = publicEvent(other);
        const {status} = event.data;
        if (Number.isInteger(status) && Number.isInteger(matched.data.status) && status !== matched.data.status) return;
        return {row: other, event: matched};
    }

    return function listMatchedTraffic(sessionId, params) {
        const filters = ["session_id = ?", "kind = 'request'"];
        const values = [sessionId];
        const tab = params.get('tab');
        const source = params.get('source');
        const text = params.get('q')?.toLowerCase();
        const url = params.get('url')?.toLowerCase();
        if (tab) {
            filters.push('tab = ?');
            values.push(tab);
        }
        if (source === 'chrome') filters.push(chromeSource);
        for (const [name, condition] of [['from', 'time >= ?'], ['to', 'time <= ?']]) {
            const value = Number(params.get(name));
            if (params.has(name) && Number.isFinite(value)) {
                filters.push(condition);
                values.push(value);
            }
        }
        const before = params.get('before')?.split(',').map(Number);
        if (before?.length === 2 && before.every(Number.isFinite)) {
            filters.push('(time < ? OR (time = ? AND rowid < ?))');
            values.push(before[0], before[0], before[1]);
        }
        const limit = Math.max(1, Math.min(200, Math.floor(Number(params.get('limit'))) || 50));
        const rows = db.prepare(`SELECT * FROM events WHERE ${filters.join(' AND ')} ORDER BY time DESC, rowid DESC`);
        const events = [];
        let next = null;
        for (const row of rows.iterate(...values)) {
            const event = publicEvent(row);
            const proxy = event.data.source === 'mitmproxy';
            const matched = counterpart(row, event, proxy);
            // The Chrome entry anchors time, tab filters and pagination for a pair.
            if (proxy && matched) continue;
            if (source === 'mitmproxy' && !proxy && !matched) continue;
            const matchingRows = matched ? [row, matched.row] : [row];
            if (text && !matchingRows.some(item => item.search.toLowerCase().includes(text))) continue;
            if (url && ![event.data.url, event.data.pageUrl, matched?.event.data.url].some(value =>
                typeof value === 'string' && value.toLowerCase().includes(url))) continue;
            if (events.length === limit) return {events, next};
            events.push(matched ? combineCaptures(event, matched.event) : event);
            next = row.time + ',' + row.rowid;
        }
        return {events, next: null};
    };
}
