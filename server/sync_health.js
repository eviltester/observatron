import { archiveUuid as uuid } from './session_archive.js';

const disconnectAfter = 75000;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;

export function createSyncHealth(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS sync_clients (
            id TEXT PRIMARY KEY, seen_at INTEGER NOT NULL, data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_receipts (session_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);
    `);
    const recordClient = db.prepare(`INSERT INTO sync_clients VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET seen_at=excluded.seen_at, data=excluded.data`);
    const recordReceipt = db.prepare(`INSERT INTO sync_receipts VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET received_at=excluded.received_at`);
    const lastReceipt = db.prepare('SELECT received_at FROM sync_receipts WHERE session_id=?');
    const forgetReceipt = db.prepare('DELETE FROM sync_receipts WHERE session_id=?');
    const allClients = db.prepare('SELECT seen_at, data FROM sync_clients ORDER BY seen_at DESC');
    const attachmentCount = db.prepare(`SELECT count(*) AS total FROM events
        LEFT JOIN uploads ON events.session_id=uploads.session_id AND events.id=uploads.id
        WHERE events.session_id=? AND kind='attachment' AND coalesce(uploads.complete,0)=0
        AND json_extract(events.data,'$.error') IS NULL`);
    const gapCount = db.prepare("SELECT count(*) AS total FROM events WHERE session_id=? AND kind='capture-gap'");
    const captureCount = db.prepare("SELECT count(*) AS total FROM events WHERE session_id=? AND kind NOT IN ('session', 'capture-gap')");

    function clients(now = Date.now()) {
        return allClients.all().map(({seen_at: seenAt, data}) => ({...JSON.parse(data), seenAt, online: now - seenAt <= disconnectAfter}));
    }

    function heartbeat(report) {
        if (!uuid.test(report?.clientId) || (report.sessionId !== undefined && !uuid.test(report.sessionId)) ||
            !nonnegative(report.tabs) || !Array.isArray(report.pending) ||
            !report.pending.every(item => uuid.test(item?.id) && nonnegative(item.entries) && nonnegative(item.files) && nonnegative(item.bytes)) ||
            new Set(report.pending.map(item => item.id)).size !== report.pending.length) {
            throw Object.assign(new Error('Invalid sync health report.'), {status: 400});
        }
        const {clientId, sessionId, tabs, pending} = report;
        const timestamp = Date.now();
        recordClient.run(clientId, timestamp, JSON.stringify({sessionId, tabs, pending: pending.map(({id, entries, files, bytes}) =>
            ({id, entries, files, bytes}))}));
        return {receivedAt: timestamp};
    }

    function summary(id) {
        const reports = clients().filter(item => item.sessionId === id || item.pending.some(pending => pending.id === id));
        const pending = reports.flatMap(item => item.pending.filter(item => item.id === id)).reduce((total, item) => ({
            entries: total.entries + item.entries, files: total.files + item.files, bytes: total.bytes + item.bytes
        }), {entries: 0, files: 0, bytes: 0});
        const tabs = reports.filter(item => item.sessionId === id && item.online).reduce((total, item) => total + item.tabs, 0);
        return {lastUpload: lastReceipt.get(id)?.received_at ?? null, lastSeen: reports[0]?.seenAt ?? null,
            online: reports.length ? reports.some(item => item.online) : null, tabs, pending: reports.length ? pending : null,
            pendingEvidence: attachmentCount.get(id).total, gaps: gapCount.get(id).total, captures: captureCount.get(id).total};
    }

    function overview() {
        const reports = clients();
        return {clients: reports.length, online: reports.filter(item => item.online).length, lastSeen: reports[0]?.seenAt ?? null};
    }

    return {heartbeat, summary, overview, receive: (id, time = Date.now()) => recordReceipt.run(id, time),
        remove: id => forgetReceipt.run(id)};
}
