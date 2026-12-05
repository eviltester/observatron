import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile, rename, rm, stat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import archiver from 'archiver';
import { archiveUuid as uuid, writeSessionArchive } from './session_archive.js';
import { prepareSessionImport } from './session_import.js';
import { createSyncHealth } from './sync_health.js';
import { collectSessionTriage, triageCategories } from './session_triage.js';
import { compareIssueGroups, searchExcerpt } from './session_query.js';
import { createProxyCapture } from './proxy_capture.js';
import { createMatchedTraffic } from './traffic_matching.js';
import { createObservatronMcp } from './mcp.js';
import { browserActions, createBrowserControl } from './browser_control.js';
import '../chrome/javascript/sync_redaction.js';

const pairingKeyPattern = /^[\da-f]{64}$/i;
const chunkSize = 8 * 1024 * 1024;
const batchSize = 12 * 1024 * 1024;
const importLifetime = 30 * 60 * 1000;
const kinds = new Set(['session', 'action', 'page', 'request', 'console', 'review', 'finding', 'note', 'attachment', 'capture-gap']);
const dashboardFiles = new Map([
    ['/', ['./dashboard/index.html', 'text/html; charset=utf-8']],
    ['/dashboard.js', ['./dashboard/dashboard.js', 'text/javascript; charset=utf-8']],
    ['/dashboard.css', ['./dashboard/dashboard.css', 'text/css; charset=utf-8']],
    ['/favicon.png', ['../chrome/icons/split-16x16.png', 'image/png']]
]);

function fail(status, message) {
    throw Object.assign(new Error(message), {status});
}

function json(response, value, status = 200) {
    response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
    response.end(JSON.stringify(value));
}

async function readBytes(request, limit) {
    const buffers = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > limit) fail(413, 'Upload exceeds the size limit.');
        buffers.push(chunk);
    }
    return Buffer.concat(buffers);
}

async function readJson(request, limit = batchSize) {
    const buffer = await readBytes(request, limit);
    try { return JSON.parse(buffer.toString('utf8')); }
    catch { fail(400, 'Invalid JSON.'); }
}

function savedQueryInput(input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 100) fail(400, 'Enter a query name of up to 100 characters.');
    const filters = {};
    for (const [key, limit] of [['q', 500], ['url', 2048], ['kind', 20], ['status', 3]]) {
        const value = input.filters?.[key];
        if (value === undefined || value === '') continue;
        if (typeof value !== 'string' || value.trim().length > limit) fail(400, 'Check the query filters.');
        if (value.trim()) filters[key] = value.trim();
    }
    if (filters.kind && !kinds.has(filters.kind)) fail(400, 'Choose a valid event type.');
    if (filters.status) {
        filters.status = filters.status.toLowerCase();
        if (!/^[1-5](?:\d{2}|xx)$/.test(filters.status)) fail(400, 'Enter an HTTP status like 404 or 5xx.');
    }
    const minBytes = input.filters?.minBytes;
    if (minBytes !== undefined) {
        if (!Number.isSafeInteger(minBytes) || minBytes < 0) fail(400, 'Enter a whole number of bytes.');
        filters.minBytes = minBytes;
    }
    if (filters.status || minBytes !== undefined) {
        if (filters.kind && filters.kind !== 'request') fail(400, 'HTTP filters apply to HTTP requests.');
        filters.kind = 'request';
    }
    return {name, filters};
}

function identical(a, b) {
    return typeof a === 'string' && a.length === b.length &&
        Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function readRange(header, size) {
    if (!header) return;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header);
    if (!match || (!match[1] && !match[2]) || !size) return null;
    const suffix = !match[1];
    const start = suffix ? Math.max(0, size - Number(match[2])) : Number(match[1]);
    const end = suffix || !match[2] ? size - 1 : Math.min(size - 1, Number(match[2]));
    return Number.isSafeInteger(start) && start <= end ? {start, end} : null;
}

function validateEvent(event) {
    if (!event || !uuid.test(event.sessionId) || typeof event.id !== 'string' || !event.id || event.id.length > 200 ||
        !Number.isSafeInteger(event.sequence) || event.sequence < 1 || !Number.isFinite(event.time) ||
        Math.abs(event.time) > 8.64e15 || !kinds.has(event.kind) || !event.data || typeof event.data !== 'object' ||
        Array.isArray(event.data) || (event.tab !== undefined && (typeof event.tab !== 'string' || event.tab.length > 100))) {
        fail(400, 'Invalid session event.');
    }
    if (event.kind === 'session' && (event.id !== event.sessionId || !['recording', 'paused', 'finished'].includes(event.data.state) ||
        typeof event.data.name !== 'string')) fail(400, 'Invalid session details.');
    if (event.kind === 'attachment' && (!uuid.test(event.id) || !Number.isSafeInteger(event.data.bytes) ||
        event.data.bytes < 0 || typeof event.data.filename !== 'string')) fail(400, 'Invalid attachment details.');
}

function titleFor(event) {
    const data = event.data;
    if (event.kind === 'request') return [data.method, data.status, data.url].filter(Boolean).join(' ');
    if (event.kind === 'action' && data.kind === 'drag') return 'Drag and drop';
    if (event.kind === 'action' && data.kind === 'input-change') return 'Input changed';
    const heading = [data.title, data.filename, data.text, data.message, data.label, data.kind, data.url]
        .find(value => typeof value === 'string' && value.trim());
    return heading?.trim().split('\n')[0].slice(0, 240) || event.kind;
}

function noteAttachments(note) {
    return ['screenshots', 'recordings', 'pages'].flatMap(key => Array.isArray(note[key]) ? note[key] : []);
}

function activityLine(event) {
    const date = new Date(event.time);
    const source = Array.isArray(event.selectors) && event.selectors.join(' → ');
    const {drag} = event;
    const endpoint = (label, selectors, point) => [label, selectors,
        Number.isFinite(point?.x) && Number.isFinite(point?.y) && point.x + ', ' + point.y + ' px'].filter(Boolean).join(' ');
    const action = drag ? 'Drag and drop' : event.kind || event.label || event.source;
    return [Number.isFinite(date.valueOf()) && date.toISOString(), action, event.pageUrl,
        drag ? endpoint('From', source, drag.start) : source,
        drag && endpoint(drag.cancelled ? 'Cancelled at' : 'To', Array.isArray(drag.targetSelectors) &&
            drag.targetSelectors.join(' → '), drag.end), event.detail].filter(Boolean).join(' · ');
}

function reportText(session, notes, evidenceLinks) {
    const lines = ['# ' + session.name, '', session.charter || '', '', '## Environment', '',
        ...Object.entries(session.environment || {}).filter(([, value]) => value).map(([key, value]) => '- ' + key + ' · ' + value), '', '## Notes', ''];
    for (const {data} of notes) {
        lines.push('### ' + (data.type || 'Note') + (data.status ? ' · ' + data.status : ''), '',
            data.timestamp || '', '', data.text || '', '');
        if (data.pageUrl) lines.push('Page · ' + data.pageUrl, '');
        if (data.closingNote) lines.push('Closing note · ' + data.closingNote, '');
        const activity = data.recentActivity?.events ?? [];
        if (activity.length) lines.push('#### Recent activity', '', ...activity.map(event => '- ' + activityLine(event)), '');
        const attachments = noteAttachments(data);
        if (attachments.length) lines.push('#### Evidence', '');
        for (const filename of attachments) {
            const path = evidenceLinks.get(filename);
            const label = String(filename).replace(/[\[\]]/g, '');
            const image = /\.(png|jpe?g)$/i.test(filename) ? '!' : '';
            lines.push(path ? '- ' + image + '[' + label + '](' + path + ')' : '- ' + label + ' (unavailable)');
        }
        lines.push('');
    }
    return lines.join('\n');
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[char]);

function reportHtml(session, notes, evidenceLinks) {
    const environment = Object.entries(session.environment || {}).filter(([, value]) => value)
        .map(([key, value]) => '<dt>' + escapeHtml(key) + '</dt><dd>' + escapeHtml(value) + '</dd>').join('');
    const articles = notes.map(({data}) => {
        const activity = (data.recentActivity?.events ?? []).map(event => '<li>' + escapeHtml(activityLine(event)) + '</li>').join('');
        const evidence = noteAttachments(data).map(filename => {
            const path = evidenceLinks.get(filename);
            const label = escapeHtml(filename);
            if (!path) return '<li>' + label + ' (unavailable)</li>';
            const image = /\.(png|jpe?g)$/i.test(filename) ? '<br><img width="600" alt="' + label + '" src="' + path + '">' : '';
            return '<li><a href="' + path + '">' + label + '</a>' + image + '</li>';
        }).join('');
        return '<article><h3>' + escapeHtml([data.type || 'Note', data.status].filter(Boolean).join(' · ')) + '</h3><p>' +
            escapeHtml([data.timestamp, data.pageUrl].filter(Boolean).join(' · ')) + '</p><pre>' + escapeHtml(data.text) + '</pre>' +
            (data.closingNote ? '<p>Closing note · ' + escapeHtml(data.closingNote) + '</p>' : '') +
            (activity ? '<h4>Recent activity</h4><ul>' + activity + '</ul>' : '') +
            (evidence ? '<h4>Evidence</h4><ul>' + evidence + '</ul>' : '') + '</article>';
    }).join('');
    return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<title>' + escapeHtml(session.name) + '</title><style>body{font:16px system-ui;margin:2rem auto;padding:0 1rem;max-width:72ch}' +
        'article{border-top:1px solid #999}pre{white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>' +
        '<main><h1>' + escapeHtml(session.name) + '</h1><pre>' + escapeHtml(session.charter) + '</pre>' +
        '<h2>Environment</h2><dl>' + environment + '</dl><h2>Notes</h2>' + articles + '</main></html>';
}

export async function startObservatronServer({port = 37685, dataDir = join(homedir(), '.observatron-server'), mitmdump} = {}) {
    await mkdir(dataDir, {recursive: true});
    const configFile = join(dataDir, 'pairing.json');
    let stored;
    try { stored = await readFile(configFile, 'utf8'); }
    catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    const config = stored?.trim() ? JSON.parse(stored.trim()) ?? {} : {};
    if (typeof config !== 'object' || Array.isArray(config)) throw new Error('Pairing configuration must be a JSON object.');
    const invalidWriteKey = !pairingKeyPattern.test(config.mcpWriteKey ?? '') ||
        config.mcpWriteKey === config.mcpKey || config.mcpWriteKey === config.key;
    if (!uuid.test(config.serverId) || !pairingKeyPattern.test(config.mcpKey ?? '') || invalidWriteKey) {
        if (!uuid.test(config.serverId)) config.serverId = randomUUID();
        if (!pairingKeyPattern.test(config.mcpKey ?? '')) config.mcpKey = randomBytes(32).toString('hex');
        if (invalidWriteKey) config.mcpWriteKey = randomBytes(32).toString('hex');
        await writeFile(configFile, JSON.stringify(config), {mode: 0o600});
    }
    let pairingKey = typeof config.key === 'string' && pairingKeyPattern.test(config.key) ? config.key : undefined;
    const dashboardToken = randomBytes(32).toString('hex');
    const dashboardCookie = 'observatron_dashboard_' + config.serverId + '=' + dashboardToken;
    let pendingPairingKey;

    function generatePairingKey() {
        if (pairingKey) return Promise.resolve(pairingKey);
        if (!pendingPairingKey) {
            const key = randomBytes(32).toString('hex');
            const temporary = configFile + '.' + randomUUID() + '.tmp';
            pendingPairingKey = (async () => {
                await writeFile(temporary, JSON.stringify({...config, key}), {flag: 'wx', mode: 0o600});
                await rename(temporary, configFile).catch(async error => {
                    await rm(temporary, {force: true});
                    throw error;
                });
                pairingKey = key;
                return key;
            })().finally(() => { pendingPairingKey = undefined; });
        }
        return pendingPairingKey;
    }
    const files = join(dataDir, 'evidence');
    const archiveDirectory = join(dataDir, 'archives');
    const importDirectory = join(dataDir, 'imports');
    await Promise.all([files, archiveDirectory, importDirectory].map(path => mkdir(path, {recursive: true})));
    for (const name of await readdir(importDirectory)) {
        if (!/^preview-[a-z0-9]+$/i.test(name)) continue;
        const path = join(importDirectory, name);
        const preview = await stat(path).catch(() => undefined);
        if (preview && Date.now() - preview.mtimeMs > importLifetime) await rm(path, {recursive: true, force: true});
    }
    const db = new DatabaseSync(join(dataDir, 'observatron.sqlite'));
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, data TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS events (
            rowid INTEGER PRIMARY KEY, session_id TEXT NOT NULL, id TEXT NOT NULL, sequence INTEGER NOT NULL,
            time REAL NOT NULL, kind TEXT NOT NULL, tab TEXT, url TEXT, search TEXT NOT NULL, data TEXT NOT NULL,
            UNIQUE(session_id, id)
        );
        CREATE INDEX IF NOT EXISTS timeline ON events(session_id, time DESC, rowid DESC);
        CREATE INDEX IF NOT EXISTS event_types ON events(session_id, kind, time DESC);
        CREATE TABLE IF NOT EXISTS uploads (
            session_id TEXT NOT NULL, id TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(session_id, id)
        );
        CREATE TABLE IF NOT EXISTS parts (
            session_id TEXT NOT NULL, id TEXT NOT NULL, offset INTEGER NOT NULL, hash TEXT NOT NULL,
            PRIMARY KEY(session_id, id, offset)
        );
        CREATE TABLE IF NOT EXISTS archives (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, archived_at TEXT NOT NULL, data TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS session_archives ON archives(session_id, archived_at DESC);
        CREATE TABLE IF NOT EXISTS restored_sessions (session_id TEXT PRIMARY KEY, hash TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS restored_hash ON restored_sessions(hash);
        CREATE TABLE IF NOT EXISTS saved_queries (
            id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, filters TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS staged_proxy_requests (
            session_id TEXT NOT NULL, id TEXT NOT NULL, time REAL NOT NULL, url TEXT NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY(session_id, id)
        );
    `);
    const getSession = db.prepare('SELECT * FROM sessions WHERE id = ?');
    const syncHealth = createSyncHealth(db);
    const getEvent = db.prepare('SELECT * FROM events WHERE session_id = ? AND id = ?');
    const getSavedQuery = db.prepare('SELECT * FROM saved_queries WHERE id = ?');
    const listMatchedTraffic = createMatchedTraffic(db, publicEvent);
    const getUpload = db.prepare('SELECT * FROM uploads WHERE session_id = ? AND id = ?');
    const getRestored = db.prepare('SELECT 1 FROM restored_sessions WHERE session_id = ?');
    const triageEvents = db.prepare("SELECT * FROM events WHERE session_id=? AND kind IN ('request','console','review','finding','note') ORDER BY time DESC, rowid DESC");
    const attachmentLocks = new Map();
    const archiving = new Set();
    const imports = new Map();
    const stageProxyRequest = db.prepare('INSERT OR IGNORE INTO staged_proxy_requests VALUES (?, ?, ?, ?, ?)');
    const hasStagedProxyRequests = db.prepare('SELECT 1 FROM staged_proxy_requests WHERE session_id = ? LIMIT 1');
    const storeProxyRequest = db.prepare(`INSERT OR IGNORE INTO events (session_id, id, sequence, time, kind, url, search, data)
        VALUES (?, ?, 1, ?, 'request', ?, ?, ?)`);
    function importProxyRequests(sessionId) {
        db.exec('BEGIN IMMEDIATE');
        try {
            db.prepare(`INSERT OR IGNORE INTO events (session_id, id, sequence, time, kind, url, search, data)
                SELECT p.session_id, p.id, 1, p.time, 'request', p.url, p.data, p.data
                FROM staged_proxy_requests p JOIN sessions s ON s.id = p.session_id
                WHERE p.session_id = ? AND s.deleted = 0 ORDER BY p.time`).run(sessionId);
            db.prepare('DELETE FROM staged_proxy_requests WHERE session_id = ?').run(sessionId);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }
    for (const row of db.prepare('SELECT DISTINCT session_id FROM staged_proxy_requests').all()) importProxyRequests(row.session_id);
    const proxyCapture = createProxyCapture({
        command: mitmdump,
        store(event, staged) {
            const data = JSON.stringify(event.data);
            const values = [event.sessionId, event.id, event.time, event.data.url, data];
            if (staged) stageProxyRequest.run(...values);
            else storeProxyRequest.run(...values, data);
        },
        importStaged: importProxyRequests,
        reportError(id, message) {
            const data = JSON.stringify({title: 'mitmproxy capture gap', gapType: 'mitmproxy', detail: message});
            try {
                db.prepare(`INSERT INTO events (session_id, id, sequence, time, kind, search, data)
                    VALUES (?, ?, 1, ?, 'capture-gap', ?, ?)`).run(id, randomUUID(), Date.now(), data, data);
            } catch (error) {
                console.warn('Could not save the mitmproxy capture gap:', error.code);
            }
        }
    });
    await Promise.all(db.prepare('SELECT id FROM sessions WHERE deleted = 1').all().map(({id}) =>
        rm(join(files, id), {recursive: true, force: true}).catch(error => console.warn('Could not remove old evidence:', error.message))));

    function ingest(events, trackUpload = true) {
        if (!Array.isArray(events) || !events.length || events.length > 100) fail(400, 'Expected a batch of 1 to 100 events.');
        events.forEach(validateEvent);
        if (events.some(event => archiving.has(event.sessionId))) fail(409, 'A session is being archived or imported. Try syncing again shortly.');
        const rejected = new Set();
        const received = new Set();
        db.exec('BEGIN IMMEDIATE');
        try {
            for (const {sessionId, id, sequence, time, kind, tab, data: payload} of events) {
                const existing = getSession.get(sessionId);
                if (existing?.deleted || getRestored.get(sessionId)) { rejected.add(sessionId); continue; }
                received.add(sessionId);
                const prior = existing && kind === 'session' ? JSON.parse(existing.data) : undefined;
                const data = prior ? {...prior, ...payload} : payload;
                if (prior?.endedByServer) {
                    data.state = 'finished';
                    data.endedAt = prior.endedAt;
                    data.endedByServer = true;
                }
                if (kind === 'session') {
                    db.prepare(`INSERT INTO sessions (id, sequence, data) VALUES (?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET sequence=excluded.sequence, data=excluded.data
                        WHERE excluded.sequence > sessions.sequence`).run(sessionId, sequence, JSON.stringify(data));
                } else if (!existing) fail(409, 'Sync the session before sending its events.');
                const url = data.url || data.pageUrl;
                const search = JSON.stringify(data);
                db.prepare(`INSERT INTO events (session_id, id, sequence, time, kind, tab, url, search, data)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(session_id, id) DO UPDATE SET sequence=excluded.sequence, time=excluded.time, tab=excluded.tab,
                    url=excluded.url, search=excluded.search, data=excluded.data
                    WHERE excluded.sequence > events.sequence AND excluded.kind = events.kind
                    AND coalesce(json_extract(excluded.data, '$.mcpRevision'), 0) >= coalesce(json_extract(events.data, '$.mcpRevision'), 0)`)
                    .run(sessionId, id, sequence, time, kind, tab ?? null, typeof url === 'string' ? url : null, search, search);
            }
            const receivedAt = Date.now();
            if (trackUpload) for (const id of received) syncHealth.receive(id, receivedAt);
            db.exec('COMMIT');
            return {accepted: events.length, deletedSessions: [...rejected]};
        } catch (error) { db.exec('ROLLBACK'); throw error; }
    }

    function readSession(id) {
        const row = getSession.get(id);
        if (!row) fail(404, 'Session not found.');
        if (row.deleted) fail(410, 'Session was deleted.');
        return JSON.parse(row.data);
    }

    function readCheckpoint(sessionId, id) {
        const checkpoint = getEvent.get(sessionId, id);
        if (checkpoint?.kind !== 'note' || JSON.parse(checkpoint.data).type !== 'checkpoint') {
            fail(404, 'Checkpoint note not found in this session.');
        }
        return checkpoint;
    }

    function readSavedQuery(id) {
        const row = getSavedQuery.get(id);
        if (!row) fail(404, 'Saved query not found.');
        return {...row, filters: JSON.parse(row.filters)};
    }

    function writeSavedQuery(id, input) {
        const {name, filters} = savedQueryInput(input);
        if (id) {
            const current = readSavedQuery(id);
            if (current.revision !== input.revision) fail(409, 'This query changed. Reopen Saved Queries and try again.');
        }
        const existing = db.prepare('SELECT id FROM saved_queries WHERE name = ?').get(name);
        if (existing && existing.id !== id) {
            fail(409, 'A saved query already uses that name.');
        }
        const queryId = id ?? randomUUID();
        db.prepare(`INSERT INTO saved_queries (id, name, filters) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE
            SET name=excluded.name, filters=excluded.filters, revision=saved_queries.revision + 1`)
            .run(queryId, name, JSON.stringify(filters));
        return readSavedQuery(queryId);
    }

    function listEvents(id, params, {checkpointsOnly = false, summaries = false, checkpoint, untilCheckpoint, status, minBytes} = {}) {
        const filters = ['session_id = ?'];
        const values = [id];
        const checkpointTab = checkpoint?.tab && (!untilCheckpoint || checkpoint.tab === untilCheckpoint.tab) ? checkpoint.tab : null;
        const trafficSource = params.get('source');
        if (['chrome', 'mitmproxy'].includes(trafficSource)) {
            filters.push("kind = 'request' AND coalesce(json_extract(data, '$.source'), 'chrome') = ?");
            values.push(trafficSource);
        }
        if (checkpointsOnly) filters.push("kind = 'note' AND json_extract(data, '$.type') = 'checkpoint'");
        if (checkpoint) {
            filters.push('(time > ? OR (time = ? AND rowid > ?))');
            values.push(checkpoint.time, checkpoint.time, checkpoint.rowid);
        }
        if (untilCheckpoint) {
            filters.push('(time < ? OR (time = ? AND rowid < ?))');
            values.push(untilCheckpoint.time, untilCheckpoint.time, untilCheckpoint.rowid);
        }
        if (status) {
            const start = status.endsWith('xx') ? Number(status[0]) * 100 : Number(status);
            filters.push("json_extract(data, '$.status') BETWEEN ? AND ?");
            values.push(start, status.endsWith('xx') ? start + 99 : start);
        }
        if (minBytes !== undefined) {
            filters.push("json_type(data, '$.encodedBytes') IN ('integer', 'real') AND json_extract(data, '$.encodedBytes') >= ?");
            values.push(minBytes);
        }
        for (const [name, column] of [['kind', 'kind'], ['tab', 'tab'], ['url', 'url'], ['q', 'search']]) {
            const value = (name === 'tab' && checkpointTab) || params.get(name);
            if (!value) continue;
            if (name === 'url') {
                filters.push("(instr(lower(url), lower(?)) > 0 OR instr(lower(json_extract(data, '$.pageUrl')), lower(?)) > 0)");
                values.push(value, value);
                continue;
            }
            filters.push(name === 'q' ? 'instr(lower(' + column + '), lower(?)) > 0' : column + ' = ?');
            values.push(value);
        }
        for (const [name, condition] of [['from', 'time >= ?'], ['to', 'time <= ?']]) {
            const value = Number(params.get(name));
            if (params.has(name) && Number.isFinite(value)) { filters.push(condition); values.push(value); }
        }
        const cursor = params.get(checkpoint ? 'after' : 'before')?.split(',').map(Number);
        if (cursor?.length === 2 && cursor.every(Number.isFinite)) {
            const compare = checkpoint ? '>' : '<';
            filters.push(`(time ${compare} ? OR (time = ? AND rowid ${compare} ?))`);
            values.push(cursor[0], cursor[0], cursor[1]);
        }
        const limit = Math.max(1, Math.min(200, Math.floor(Number(params.get('limit'))) || 50));
        const order = checkpoint ? 'time ASC, rowid ASC' : 'time DESC, rowid DESC';
        const rows = db.prepare('SELECT * FROM events WHERE ' + filters.join(' AND ') + ' ORDER BY ' + order + ' LIMIT ?')
            .all(...values, limit + 1);
        const more = rows.length > limit;
        const timeline = rows.slice(0, limit);
        const last = timeline.at(-1);
        const events = timeline.map(row => {
            const event = publicEvent(row);
            return summaries ? {id: event.id, title: event.title, time: event.time, tab: event.tab} : event;
        });
        return {events, next: more ? last.time + ',' + last.rowid : null};
    }

    function publicEvent(row) {
        const event = {id: row.id, kind: row.kind, time: row.time, tab: row.tab, data: JSON.parse(row.data)};
        event.title = titleFor(event);
        if (event.kind === 'attachment') event.ready = Boolean(getUpload.get(row.session_id, row.id)?.complete);
        if (event.kind === 'capture-gap') event.gap = describeCaptureGap(row.session_id, event);
        return event;
    }

    const nextChromeTraffic = db.prepare(`SELECT time FROM events WHERE session_id=? AND kind='request' AND time>?
        AND tab=? AND coalesce(json_extract(data,'$.source'), 'chrome')='chrome' ORDER BY time LIMIT 1`);
    const nextProxyTraffic = db.prepare(`SELECT time FROM events WHERE session_id=? AND kind='request' AND time>?
        AND json_extract(data,'$.source')='mitmproxy' ORDER BY time LIMIT 1`);

    function describeCaptureGap(sessionId, {title, time, tab, data}) {
        const chromeTab = data.gapType === 'chrome-tab' || ['Chrome ended capture on this tab', 'Could not record this tab'].includes(title);
        const proxy = data.gapType === 'mitmproxy' || title === 'mitmproxy capture gap';
        if (proxy) return {timestampLabel: 'Detected at', nextTrafficAt: nextProxyTraffic.get(sessionId, time)?.time};
        if (!chromeTab || !tab) return {timestampLabel: title === 'Recording paused' ? 'Paused at' : 'Recorded at'};
        const gap = {timestampLabel: 'Gap started at'};
        if (Number.isFinite(data.resumedAt) && data.resumedAt >= time) {
            return {...gap, resumedAt: data.resumedAt, durationMs: data.resumedAt - time};
        }
        const next = nextChromeTraffic.get(sessionId, time, tab)?.time;
        if (next !== undefined) return {...gap, nextTrafficAt: next, elapsedMs: next - time, sameTab: true};
        const session = getSession.get(sessionId);
        const endedAt = session && Date.parse(JSON.parse(session.data).endedAt);
        if (Number.isFinite(endedAt) && endedAt >= time) return {...gap, sessionEndedAt: endedAt, elapsedMs: endedAt - time};
        return gap;
    }

    function runSavedQuery(sessionId, id, params) {
        const query = readSavedQuery(id);
        if (params.has('revision') && Number(params.get('revision')) !== query.revision) {
            fail(409, 'This query changed. Reopen Saved Queries and try again.');
        }
        const start = params.get('fromCheckpoint');
        const end = params.get('toCheckpoint');
        if ((params.has('fromCheckpoint') || params.has('toCheckpoint')) && (!start || !end)) {
            fail(400, 'Choose both checkpoints.');
        }
        const checkpoint = start ? readCheckpoint(sessionId, start) : undefined;
        const untilCheckpoint = end ? readCheckpoint(sessionId, end) : undefined;
        if (checkpoint && (checkpoint.time > untilCheckpoint.time ||
            (checkpoint.time === untilCheckpoint.time && checkpoint.rowid >= untilCheckpoint.rowid))) {
            fail(400, 'Choose an end checkpoint after the start checkpoint.');
        }
        const {status, minBytes, ...filters} = query.filters;
        const search = new URLSearchParams(filters);
        for (const key of ['before', 'after', 'limit']) {
            if (params.has(key)) search.set(key, params.get(key));
        }
        return listEvents(sessionId, search, {checkpoint, untilCheckpoint, status, minBytes});
    }

    function triageSummary(sessionId, group) {
        const events = function* () {
            for (const row of triageEvents.iterate(sessionId)) yield publicEvent(row);
        };
        return collectSessionTriage(events(), group);
    }

    function sessionTriage(sessionId, parameters) {
        const group = parameters.get('group');
        const summary = triageSummary(sessionId, group);
        const offset = Math.max(0, Math.floor(Number(parameters.get('offset'))) || 0);
        const limit = Math.max(1, Math.min(100, Math.floor(Number(parameters.get('limit'))) || 50));
        if (group) {
            const {matches} = summary;
            return {matches: matches.slice(offset, offset + limit), next: offset + limit < matches.length ? offset + limit : null};
        }
        const category = parameters.get('category');
        const search = parameters.get('q')?.trim().toLowerCase();
        const groups = summary.groups.filter(item => (!category || item.category === category) &&
            (!search || [item.title, item.resource].some(value => typeof value === 'string' && value.toLowerCase().includes(search))));
        const totals = {};
        for (const item of summary.groups) totals[item.category] = (totals[item.category] ?? 0) + item.count;
        return {groups: groups.slice(offset, offset + limit), next: offset + limit < groups.length ? offset + limit : null,
            categories: triageCategories, totals, bugs: summary.bugs};
    }

    function searchSessions(parameters) {
        const query = parameters.get('q')?.trim();
        if (!query || query.length > 300) fail(400, 'Enter search text up to 300 characters.');
        const clauses = ['sessions.deleted=0', 'instr(lower(events.search), lower(?)) > 0'];
        const args = [query];
        const session = parameters.get('session');
        if (session) {
            if (!uuid.test(session)) fail(400, 'Choose a valid session.');
            clauses.push('events.session_id=?');
            args.push(session);
        }
        const kind = parameters.get('kind');
        if (kind) {
            if (!kinds.has(kind)) fail(400, 'Choose a valid event type.');
            clauses.push('events.kind=?');
            args.push(kind);
        }
        const before = parameters.get('before')?.split(',').map(Number);
        if (before?.length === 2 && before.every(Number.isFinite)) {
            clauses.push('(events.time < ? OR (events.time = ? AND events.rowid < ?))');
            args.push(before[0], before[0], before[1]);
        }
        const limit = Math.max(1, Math.min(100, Math.floor(Number(parameters.get('limit'))) || 50));
        const rows = db.prepare("SELECT events.*, json_extract(sessions.data,'$.name') AS session_name " +
            'FROM events JOIN sessions ON sessions.id=events.session_id WHERE ' + clauses.join(' AND ') +
            ' ORDER BY events.time DESC, events.rowid DESC LIMIT ?').all(...args, limit + 1);
        const shown = rows.slice(0, limit);
        const last = shown.at(-1);
        return {results: shown.map(row => {
            const event = publicEvent(row);
            return {sessionId: row.session_id, sessionName: row.session_name, id: event.id, time: event.time,
                kind: event.kind, title: event.title, tab: event.tab, excerpt: searchExcerpt(event.data, query)};
        }), next: rows.length > limit ? last.time + ',' + last.rowid : null};
    }

    function compareSessions(parameters) {
        const baselineId = parameters.get('baseline');
        const candidateId = parameters.get('candidate');
        if (!uuid.test(baselineId) || !uuid.test(candidateId) || baselineId === candidateId) fail(400, 'Choose two different sessions.');
        const describe = (id, session, summary) => {
            const rows = db.prepare('SELECT kind, count(*) AS count FROM events WHERE session_id=? GROUP BY kind').all(id);
            return {id, name: session.name, startedAt: session.startedAt, environment: session.environment,
                counts: Object.fromEntries(rows.map(({kind, count}) => [kind, count])), openBugs: summary.bugs.length};
        };
        const baseline = readSession(baselineId);
        const candidate = readSession(candidateId);
        const before = triageSummary(baselineId);
        const after = triageSummary(candidateId);
        return {baseline: describe(baselineId, baseline, before), candidate: describe(candidateId, candidate, after),
            categories: triageCategories, changes: compareIssueGroups(before.groups, after.groups)};
    }

    function describeSession(id, session = readSession(id)) {
        const tabs = db.prepare('SELECT DISTINCT tab FROM events WHERE session_id=? AND tab IS NOT NULL ORDER BY tab').all(id);
        const totals = db.prepare('SELECT kind, count(*) AS total FROM events WHERE session_id=? GROUP BY kind').all(id);
        return {...session, id, imported: Boolean(getRestored.get(id)), syncHealth: syncHealth.summary(id),
            proxyCapture: proxyCapture.status(id), tabs: tabs.map(row => row.tab),
            totals: Object.fromEntries(totals.map(({kind, total}) => [kind, total]))};
    }

    function savedQueries() {
        const rows = db.prepare('SELECT * FROM saved_queries ORDER BY name').all();
        return {queries: rows.map(row => ({...row, filters: JSON.parse(row.filters)}))};
    }

    const browserControl = createBrowserControl({
        authenticate: key => Boolean(pairingKey && identical(key, pairingKey)),
        readNotes(sessionId, after) {
            const rows = db.prepare(`SELECT rowid, data FROM events WHERE session_id=? AND kind='note'
                AND json_extract(data, '$.mcpRevision') > 0 AND rowid>? ORDER BY rowid LIMIT 9`).all(sessionId, after);
            return {notes: rows.slice(0, 8).map(row => JSON.parse(row.data)), next: rows.length > 8 ? rows[7].rowid : null};
        }
    });

    function requireWritableMcpSession(sessionId) {
        readSession(sessionId);
        if (getRestored.get(sessionId)) fail(409, 'This session was restored as a snapshot.');
        if (archiving.has(sessionId)) fail(409, 'Wait for the session archive operation to finish.');
    }

    async function endServerSession({sessionId}) {
        requireWritableMcpSession(sessionId);
        const session = readSession(sessionId);
        if (session.state !== 'finished') {
            const endedAt = new Date().toISOString();
            const data = {...session, state: 'finished', endedAt, endedByServer: true};
            db.prepare('UPDATE sessions SET data = ? WHERE id = ?').run(JSON.stringify(data), sessionId);
            browserControl.notifySessionEnded(sessionId, endedAt);
        }
        await proxyCapture.stopSession(sessionId);
        return describeSession(sessionId);
    }

    function createMcpNote({sessionId, text, type, pageUrl, tab, attachmentIds = [], requestId = randomUUID()}) {
        requireWritableMcpSession(sessionId);
        const id = 'note-' + requestId;
        const existing = getEvent.get(sessionId, id);
        if (existing) {
            const event = publicEvent(existing);
            if (event.kind !== 'note' || event.data.origin !== 'mcp') fail(409, 'That note ID is already in use.');
            return {sessionId, eventId: id, note: event.data};
        }
        if (pageUrl && !/^https?:\/\//i.test(pageUrl)) fail(400, 'Enter an HTTP or HTTPS page URL.');
        const now = Date.now();
        const note = {id: requestId, sessionId, text, type, origin: 'mcp', mcpRevision: 1, mcpTextRevision: 1,
            timestamp: new Date(now).toISOString(),
            status: ['question', 'todo', 'bug'].includes(type) ? 'open' : 'closed', pageUrl: pageUrl ?? null,
            syncTab: tab, screenshots: [], recordings: [], pages: []};
        for (const attachmentId of new Set(attachmentIds)) {
            const item = getEvent.get(sessionId, attachmentId);
            if (item?.kind !== 'attachment' || !getUpload.get(sessionId, attachmentId)?.complete) {
                fail(400, 'Choose completed attachments from this session.');
            }
            const {filename} = JSON.parse(item.data);
            if (/\.(png|jpe?g|webp)$/i.test(filename)) note.screenshots.push(filename);
            else if (/\.webm$/i.test(filename)) note.recordings.push(filename);
            else if (/\.mhtml?$/i.test(filename)) note.pages.push(filename);
            else fail(400, 'Choose a screenshot, WebM recording, or saved page.');
        }
        const saved = globalThis.observatronSyncRedaction.syncRedactValue(note);
        ingest([{sessionId, id, time: now, sequence: 1, kind: 'note', tab, data: saved}], false);
        browserControl.notify(sessionId, saved);
        return {sessionId, eventId: id, note: saved};
    }

    function updateMcpNote({sessionId, eventId, text, type, status, closingNote}) {
        requireWritableMcpSession(sessionId);
        const row = getEvent.get(sessionId, eventId);
        if (row?.kind !== 'note') fail(404, 'Note not found in this session.');
        const note = JSON.parse(row.data);
        if (text === undefined && type === undefined && status === undefined && closingNote === undefined) {
            fail(400, 'Provide at least one note field to update.');
        }
        const nextType = type ?? note.type;
        const closable = ['question', 'todo', 'bug'].includes(nextType) || (typeof nextType === 'string' && nextType.endsWith('[]'));
        if (!closable && (status === 'open' || closingNote)) fail(400, 'This type of note cannot be opened or closed.');
        const nextStatus = closable ? status ?? (type !== undefined && type !== note.type ? 'open' : note.status) : 'closed';
        if (closingNote && nextStatus !== 'closed') fail(400, 'A closing note requires closed status.');
        const revision = (note.mcpRevision ?? 0) + 1;
        const saved = globalThis.observatronSyncRedaction.syncRedactValue({...note,
            id: note.id ?? eventId.replace(/^note-/, ''), type: nextType, text: text ?? note.text,
            status: nextStatus, closingNote: closable && nextStatus === 'closed' ? closingNote ?? note.closingNote : undefined,
            mcpRevision: revision, mcpTextRevision: text === undefined ? note.mcpTextRevision : revision});
        const jsonNote = JSON.stringify(saved);
        db.prepare('UPDATE events SET data=?, search=? WHERE session_id=? AND id=?').run(jsonNote, jsonNote, sessionId, eventId);
        browserControl.notify(sessionId, saved);
        return {sessionId, eventId, note: saved};
    }

    const mcpParams = values => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined));
    const summaryResults = result => ({...result, events: result.events.map(({id, kind, time, tab, title, data, gap}) =>
        ({id, kind, time, tab, title, url: data.url, pageUrl: data.pageUrl, gap}))});
    const {serve: serveMcp, catalog: mcpToolCatalog} = createObservatronMcp({
        sessions({limit, offset}) {
            const rows = db.prepare("SELECT id, data FROM sessions WHERE deleted = 0 ORDER BY json_extract(data, '$.startedAt') DESC, id LIMIT ? OFFSET ?")
                .all(limit + 1, offset);
            return {sessions: rows.slice(0, limit).map(row => {
                const {name, state, startedAt, endedAt, environment} = JSON.parse(row.data);
                return {id: row.id, name, state, startedAt, endedAt, environment};
            }), nextOffset: rows.length > limit ? offset + limit : null};
        },
        session: ({sessionId}) => describeSession(sessionId),
        timeline({sessionId, afterCheckpoint, ...values}) {
            readSession(sessionId);
            const checkpoint = afterCheckpoint ? readCheckpoint(sessionId, afterCheckpoint) : undefined;
            return summaryResults(listEvents(sessionId, mcpParams(values), {checkpoint}));
        },
        search: ({sessionId, ...values}) => searchSessions(mcpParams({...values, session: sessionId})),
        event({sessionId, eventId, includeBodies, bodyOffset}) {
            readSession(sessionId);
            const row = getEvent.get(sessionId, eventId);
            if (!row) fail(404, 'Timeline entry not found.');
            const event = publicEvent(row);
            if (event.kind === 'request') {
                for (const field of ['requestBody', 'responseBody']) {
                    if (!event.data[field]) continue;
                    const {text, ...metadata} = event.data[field];
                    event.data[field] = metadata;
                    if (typeof text !== 'string') continue;
                    metadata.capturedCharacters = text.length;
                    if (includeBodies) {
                        const end = bodyOffset + 8000;
                        metadata.text = text.slice(bodyOffset, end);
                        metadata.nextOffset = end < text.length ? end : null;
                    }
                }
            }
            const origin = 'http://' + host();
            return {...event, dashboardUrl: origin + '/session/' + sessionId + '?' + new URLSearchParams({event: eventId}),
                attachmentUrl: event.ready ? origin + '/api/v1/sessions/' + sessionId + '/attachments/' + eventId : undefined};
        },
        compare(values) {
            const result = compareSessions(mcpParams(values));
            const counts = Object.fromEntries(Object.entries(result.changes).map(([name, groups]) => [name, groups.length]));
            const changes = Object.fromEntries(Object.entries(result.changes).map(([name, groups]) => [name, groups.slice(0, 20)]));
            return {...result, counts, changes};
        },
        checkpoints({sessionId, ...values}) {
            readSession(sessionId);
            return listEvents(sessionId, mcpParams(values), {checkpointsOnly: true, summaries: true});
        },
        savedQueries,
        query({sessionId, queryId, ...values}) {
            readSession(sessionId);
            return summaryResults(runSavedQuery(sessionId, queryId, mcpParams(values)));
        }
    }, {
        createNote: createMcpNote,
        updateNote: updateMcpNote,
        endSession: endServerSession,
        targets: ({sessionId}) => ({targets: browserControl.targets(sessionId), actions: browserActions}),
        options: browserControl.options,
        run: browserControl.run,
        status: browserControl.status
    });

    function withSessionFiles(id, action) {
        const op = (attachmentLocks.get(id) ?? Promise.resolve()).catch(() => {}).then(action);
        attachmentLocks.set(id, op);
        return op.finally(() => { if (attachmentLocks.get(id) === op) attachmentLocks.delete(id); });
    }

    function removeLiveSession(sessionId) {
        for (const table of ['events', 'uploads', 'parts']) db.prepare('DELETE FROM ' + table + ' WHERE session_id=?').run(sessionId);
        db.prepare("UPDATE sessions SET deleted=1, data='{}' WHERE id=?").run(sessionId);
        syncHealth.remove(sessionId);
    }

    function existingImport(hash) {
        return db.prepare(`SELECT sessions.id FROM restored_sessions JOIN sessions ON sessions.id=restored_sessions.session_id
            WHERE hash=? AND deleted=0 LIMIT 1`).get(hash)?.id;
    }

    async function discardImport(token) {
        const stage = imports.get(token);
        if (!stage || stage.busy) return;
        imports.delete(token);
        clearTimeout(stage.expiry);
        await rm(stage.directory, {recursive: true, force: true});
    }

    function expireImport(token, stage) {
        stage.expiry = setTimeout(() => {
            void discardImport(token).catch(error => console.warn('Could not remove import staging:', error.message));
        }, importLifetime).unref();
    }

    async function previewImport(request, archiveFile) {
        const directory = await mkdtemp(join(importDirectory, 'preview-'));
        try {
            const filename = archiveFile ?? join(directory, 'session.zip');
            if (!archiveFile) await pipeline(request, createWriteStream(filename, {flags: 'wx'}));
            const stage = await prepareSessionImport(filename, directory, validateEvent);
            const {session, events, evidence, archivedAt} = stage.manifest;
            const existing = getSession.get(session.id);
            const token = randomUUID();
            imports.set(token, stage);
            expireImport(token, stage);
            const duplicate = existingImport(stage.hash);
            return {token, name: session.data.name, startedAt: session.data.startedAt, archivedAt,
                events: events.count, evidence: evidence.length, bytes: events.bytes + evidence.reduce((sum, file) => sum + file.bytes, 0),
                existingSession: duplicate, conflict: Boolean(existing && !existing.deleted && !duplicate)};
        } catch (error) {
            await rm(directory, {recursive: true, force: true});
            if (error.status) throw error;
            fail(400, 'Could not import the session ZIP. ' + error.message);
        }
    }

    async function importSession(token, asCopy) {
        const stage = imports.get(token);
        if (!stage) fail(404, 'Import preview expired. Choose the ZIP again.');
        if (stage.busy) fail(409, 'This import is already running.');
        const {session, evidence} = stage.manifest;
        stage.busy = true;
        clearTimeout(stage.expiry);
        let result;
        try {
            result = await withSessionFiles(session.id, async () => {
                const existing = existingImport(stage.hash);
                if (existing) return {sessionId: existing, duplicate: true};
                const collision = getSession.get(session.id);
                if (collision && !collision.deleted && !asCopy) fail(409, 'This session already exists. Import a separate copy to keep both.');
                const id = collision && !collision.deleted ? randomUUID() : session.id;
                const destination = join(files, id);
                const stagedEvidence = join(stage.directory, 'evidence');
                archiving.add(id);
                let stagedFilesMoved = false;
                let committed = false;
                try {
                    // A deleted session may still have a directory after an interrupted cleanup.
                    await rm(destination, {recursive: true, force: true});
                    await rename(stagedEvidence, destination);
                    stagedFilesMoved = true;
                    db.prepare('ATTACH DATABASE ? AS incoming').run(stage.file);
                    try {
                        db.exec('BEGIN IMMEDIATE');
                        try {
                            db.prepare(`INSERT INTO sessions (id, sequence, data) VALUES (?, ?, ?)
                                ON CONFLICT(id) DO UPDATE SET sequence=excluded.sequence, data=excluded.data, deleted=0`)
                                .run(id, session.sequence, JSON.stringify(session.data));
                            db.prepare(`INSERT OR REPLACE INTO restored_sessions VALUES (?, ?)`).run(id, stage.hash);
                            db.prepare(`INSERT INTO events (session_id, id, sequence, time, kind, tab, url, search, data)
                                SELECT ?, CASE WHEN kind='session' THEN ? ELSE id END, sequence, time, kind, tab, url, data, data
                                FROM incoming.events ORDER BY rowid`).run(id, id);
                            const upload = db.prepare('INSERT INTO uploads VALUES (?, ?, ?, 1)');
                            for (const asset of evidence) upload.run(id, asset.id, asset.bytes);
                            db.exec('COMMIT');
                            committed = true;
                        } catch (error) { db.exec('ROLLBACK'); throw error; }
                    } finally { db.exec('DETACH DATABASE incoming'); }
                } catch (error) {
                    if (stagedFilesMoved && !committed) await rename(destination, stagedEvidence);
                    throw error;
                } finally {
                    archiving.delete(id);
                }
                return {sessionId: id, duplicate: false};
            });
            return result;
        } finally {
            stage.busy = false;
            if (result) await discardImport(token).catch(error => console.warn('Could not remove import staging:', error.message));
            else expireImport(token, stage);
        }
    }

    async function archiveSession(sessionId) {
        return withSessionFiles(sessionId, async () => {
            const row = getSession.get(sessionId);
            if (row?.deleted) {
                const archive = db.prepare('SELECT data FROM archives WHERE session_id=? ORDER BY archived_at DESC LIMIT 1').get(sessionId);
                if (archive) return JSON.parse(archive.data);
            }
            const data = readSession(sessionId);
            if (data.state !== 'finished') fail(409, 'Finish this session and let its uploads complete before archiving it.');
            if (proxyCapture.active(sessionId)) fail(409, 'Wait for the proxy capture to finish importing before archiving this session.');
            if (hasStagedProxyRequests.get(sessionId)) fail(409, 'Restart Observatron Server to import staged proxy traffic before archiving.');
            const pending = syncHealth.summary(sessionId).pending;
            if (pending?.entries || pending?.files) fail(409, 'Wait for the extension to send the pending uploads for this session.');
            const assets = db.prepare("SELECT id, data FROM events WHERE session_id=? AND kind='attachment'").all(sessionId);
            const evidence = assets.flatMap(asset => {
                const upload = getUpload.get(sessionId, asset.id);
                const details = JSON.parse(asset.data);
                if (!upload?.complete) {
                    if (details.error) return [];
                    fail(409, 'Wait for pending evidence uploads to finish before archiving this session.');
                }
                return [{id: asset.id, filename: details.filename, bytes: upload.bytes, path: join(files, sessionId, asset.id)}];
            });
            archiving.add(sessionId);
            const id = randomUUID();
            const filename = join(archiveDirectory, id + '.zip');
            try {
                const events = function* () {
                    const rows = db.prepare('SELECT id, sequence, time, kind, tab, data FROM events WHERE session_id=? ORDER BY rowid')
                        .iterate(sessionId);
                    for (const event of rows) yield {...event, sessionId, tab: event.tab ?? undefined, data: JSON.parse(event.data)};
                };
                const manifest = await writeSessionArchive(filename, {id, session: {id: sessionId, sequence: row.sequence, data},
                    events: events(), evidence});
                const archive = {id, sessionId, name: data.name, startedAt: data.startedAt, archivedAt: manifest.archivedAt,
                    events: manifest.events.count, evidence: manifest.evidence.length, bytes: (await stat(filename)).size};
                try {
                    db.exec('BEGIN IMMEDIATE');
                    try {
                        db.prepare('INSERT INTO archives VALUES (?, ?, ?, ?)').run(id, sessionId, archive.archivedAt, JSON.stringify(archive));
                        removeLiveSession(sessionId);
                        db.exec('COMMIT');
                    } catch (error) { db.exec('ROLLBACK'); throw error; }
                } catch (error) {
                    await rm(filename, {force: true});
                    throw error;
                }
                await rm(join(files, sessionId), {recursive: true, force: true})
                    .catch(error => console.warn('Could not remove archived evidence:', error.message));
                return archive;
            } finally {
                archiving.delete(sessionId);
            }
        });
    }

    async function upload(request, sessionId, id, part) {
        const data = await readBytes(request, chunkSize);
        return withSessionFiles(sessionId, async () => {
            readSession(sessionId);
            if (getRestored.get(sessionId)) fail(410, 'This session is an imported snapshot.');
            const asset = getEvent.get(sessionId, id);
            if (asset?.kind !== 'attachment') fail(404, 'Attachment details have not been synced.');
            const total = JSON.parse(asset.data).bytes;
            const offset = part * chunkSize;
            if (!Number.isSafeInteger(offset) || offset > total || (offset === total && total !== 0) ||
                data.length !== Math.min(chunkSize, total - offset)) fail(400, 'Invalid attachment chunk.');
            const hash = createHash('sha256').update(data).digest('hex');
            const stored = db.prepare('SELECT hash FROM parts WHERE session_id = ? AND id = ? AND offset = ?').get(sessionId, id, offset);
            if (stored && stored.hash !== hash) fail(409, 'An attachment chunk already contains different data.');
            const uploadState = getUpload.get(sessionId, id);
            if (uploadState?.complete) {
                syncHealth.receive(sessionId);
                return {complete: true, bytes: uploadState.bytes};
            }
            const directory = join(files, sessionId);
            const partial = join(directory, id + '.partial');
            const final = join(directory, id);
            const persisted = uploadState?.bytes ?? 0;
            if (!stored && offset !== persisted) fail(409, 'An earlier attachment chunk is missing.');
            await mkdir(directory, {recursive: true});
            if (!stored) {
                const handle = await open(partial, offset === 0 ? 'w' : 'r+');
                try {
                    await handle.write(data, 0, data.length, offset).then(({bytesWritten}) => {
                        if (bytesWritten !== data.length) throw new Error('Could not write the entire attachment chunk.');
                    });
                    await handle.sync();
                } finally { await handle.close(); }
                db.exec('BEGIN IMMEDIATE');
                try {
                    db.prepare('INSERT INTO parts VALUES (?, ?, ?, ?)').run(sessionId, id, offset, hash);
                    db.prepare(`INSERT INTO uploads VALUES (?, ?, ?, 0)
                        ON CONFLICT(session_id, id) DO UPDATE SET bytes=excluded.bytes`).run(sessionId, id, offset + data.length);
                    db.exec('COMMIT');
                } catch (error) { db.exec('ROLLBACK'); throw error; }
            }
            const bytes = getUpload.get(sessionId, id).bytes;
            if (bytes === total) {
                if (!(await stat(final).catch(() => null))) await rename(partial, final);
                db.prepare('UPDATE uploads SET complete=1 WHERE session_id=? AND id=?').run(sessionId, id);
            }
            syncHealth.receive(sessionId);
            return {complete: bytes === total, bytes};
        });
    }

    const host = () => '127.0.0.1:' + server.address().port;
    const server = createServer(async (request, response) => {
        try {
            if (request.headers.host !== host()) fail(403, 'Use the local server address.');
            const url = new URL(request.url, 'http://' + host());
            const method = request.method;
            const origin = request.headers.origin;
            const localOrigin = 'http://' + host();
            const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '');
            if (origin && origin !== localOrigin && !extensionOrigin) fail(403, 'Origin is outside Observatron Server.');
            response.setHeader('Cache-Control', 'no-store');
            response.setHeader('X-Content-Type-Options', 'nosniff');
            response.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
            if (extensionOrigin) {
                response.setHeader('Access-Control-Allow-Origin', origin);
                response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
                response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
            }
            if (method === 'OPTIONS') { response.writeHead(204).end(); return; }
            const pathname = url.pathname;
            const pagePath = pathname.replace(/\/$/, '');
            const sessionPage = /^\/session\/([^/]+)$/.exec(pagePath);
            const dashboardFile = dashboardFiles.get(pathname) ??
                (['/sessions', '/archives', '/search', '/compare'].includes(pagePath) || uuid.test(sessionPage?.[1]) ? dashboardFiles.get('/') : undefined);
            if (method === 'GET' && dashboardFile) {
                const [file, type] = dashboardFile;
                const body = await readFile(new URL(file, import.meta.url));
                response.writeHead(200, {'Content-Type': type}).end(body);
                return;
            }
            const localDashboard = origin === localOrigin && (!request.headers['sec-fetch-site'] ||
                request.headers['sec-fetch-site'] === 'same-origin');
            if (method === 'POST' && ['/api/v1/dashboard', '/api/v1/login'].includes(pathname)) {
                if (!localDashboard) fail(403, 'Open the local dashboard in your browser.');
                if (pathname === '/api/v1/login' && (!pairingKey || !identical((await readJson(request, 1024))?.key, pairingKey))) {
                    fail(401, 'Pairing key is incorrect.');
                }
                response.setHeader('Set-Cookie', dashboardCookie + '; HttpOnly; SameSite=Strict; Path=/api/v1');
                return json(response, {success: true});
            }
            const bearer = Boolean(pairingKey && identical(request.headers.authorization, 'Bearer ' + pairingKey));
            const mcpBearer = identical(request.headers.authorization, 'Bearer ' + config.mcpKey);
            const mcpWriter = identical(request.headers.authorization, 'Bearer ' + config.mcpWriteKey);
            const dashboard = !extensionOrigin && !['cross-site', 'same-site'].includes(request.headers['sec-fetch-site']) &&
                request.headers.cookie?.split(';').some(value => identical(value.trim(), dashboardCookie));
            if (pathname === '/mcp') {
                if (origin && !localDashboard) fail(403, 'MCP is available on the local server only.');
                if (!mcpBearer && !mcpWriter) {
                    response.setHeader('WWW-Authenticate', 'Bearer realm="Observatron MCP"');
                    fail(401, 'Use an MCP key from the local dashboard.');
                }
                return await serveMcp(request, response, method === 'POST' ? await readJson(request, 128 * 1024) : undefined, mcpWriter);
            }
            if (pathname === '/api/v1/mcp-access' && method === 'POST' && dashboard && localDashboard) {
                return json(response, {url: localOrigin + '/mcp', key: config.mcpKey});
            }
            if (pathname === '/api/v1/mcp-tools' && method === 'GET' && dashboard) return json(response, mcpToolCatalog);
            if (pathname === '/api/v1/mcp-write-access' && method === 'POST' && dashboard && localDashboard) {
                return json(response, {url: localOrigin + '/mcp', key: config.mcpWriteKey});
            }
            if (method === 'POST' && pathname === '/api/v1/pairing') {
                if (!localDashboard) fail(403, 'Open the local dashboard to manage pairing.');
                if (!dashboard) fail(401, 'Open the local dashboard to manage pairing.');
                const {generate} = await readJson(request, 1024) ?? {};
                if (!pairingKey && generate !== true) fail(409, 'Generate a pairing key first.');
                return json(response, {key: generate === true ? await generatePairingKey() : pairingKey});
            }
            const mcpEvidence = (mcpBearer || mcpWriter) && method === 'GET' &&
                /^\/api\/v1\/sessions\/[^/]+\/attachments\/[^/]+$/.test(pathname);
            if (!bearer && !dashboard && !mcpEvidence) fail(401, 'Sign in to Observatron Server.');
            if (method === 'GET' && pathname === '/api/v1/status' && bearer) return json(response, {serverId: config.serverId, chunkSize});
            if (method === 'POST' && pathname === '/api/v1/events' && bearer) return json(response, ingest((await readJson(request))?.events));
            if (method === 'POST' && pathname === '/api/v1/sync-health' && bearer) {
                const report = await readJson(request, 128 * 1024);
                const receipt = syncHealth.heartbeat(report);
                const row = report.sessionId && getSession.get(report.sessionId);
                const state = row && !row.deleted ? JSON.parse(row.data) : undefined;
                return json(response, state?.endedByServer ? {...receipt, endedAt: state.endedAt} : receipt);
            }
            if (method === 'GET' && pathname === '/api/v1/search') return json(response, searchSessions(url.searchParams));
            if (method === 'GET' && pathname === '/api/v1/compare') return json(response, compareSessions(url.searchParams));
            if (pathname === '/api/v1/saved-queries') {
                if (method === 'GET') {
                    return json(response, savedQueries());
                }
                if (method === 'POST' && dashboard && localDashboard) {
                    return json(response, writeSavedQuery(undefined, await readJson(request, 16 * 1024)), 201);
                }
            }
            const savedQueryId = /^\/api\/v1\/saved-queries\/([^/]+)$/.exec(pathname)?.[1];
            if (uuid.test(savedQueryId) && dashboard && localDashboard) {
                if (method === 'PUT') return json(response, writeSavedQuery(savedQueryId, await readJson(request, 16 * 1024)));
                if (method === 'DELETE') {
                    const query = readSavedQuery(savedQueryId);
                    if (Number(url.searchParams.get('revision')) !== query.revision) {
                        fail(409, 'This query changed. Reopen Saved Queries and try again.');
                    }
                    db.prepare('DELETE FROM saved_queries WHERE id = ?').run(savedQueryId);
                    return json(response, {deleted: true});
                }
            }
            if (method === 'GET' && pathname === '/api/v1/archives' && dashboard) {
                const archives = db.prepare('SELECT data FROM archives ORDER BY archived_at DESC').all().map(row => JSON.parse(row.data));
                return json(response, {archives, pairingReady: Boolean(pairingKey)});
            }
            if (method === 'POST' && pathname === '/api/v1/imports' && dashboard && localDashboard) {
                return json(response, await previewImport(request), 201);
            }
            const importRoute = /^\/api\/v1\/imports\/([^/]+)$/.exec(pathname);
            if (dashboard && localDashboard && uuid.test(importRoute?.[1])) {
                if (method === 'POST') {
                    const input = await readJson(request, 1024);
                    return json(response, await importSession(importRoute[1], input?.asCopy === true));
                }
                if (method === 'DELETE') {
                    await discardImport(importRoute[1]);
                    return json(response, {discarded: true});
                }
            }
            const restoreRoute = /^\/api\/v1\/archives\/([^/]+)\/restore$/.exec(pathname);
            if (method === 'POST' && dashboard && localDashboard && uuid.test(restoreRoute?.[1])) {
                const id = restoreRoute[1];
                const filename = join(archiveDirectory, id + '.zip');
                const row = db.prepare('SELECT 1 FROM archives WHERE id=?').get(id);
                if (!row || !(await stat(filename).catch(() => null))?.isFile()) fail(404, 'Archive ZIP not found.');
                return json(response, await previewImport(request, filename), 201);
            }
            const archiveRoute = /^\/api\/v1\/archives\/([^/]+)\/download$/.exec(pathname);
            if (method === 'GET' && dashboard && uuid.test(archiveRoute?.[1])) {
                const id = archiveRoute[1];
                const row = db.prepare('SELECT data FROM archives WHERE id=?').get(id);
                if (!row) fail(404, 'Archive not found.');
                const filename = join(archiveDirectory, id + '.zip');
                const file = await stat(filename).catch(() => undefined);
                if (!file?.isFile()) fail(404, 'The archive ZIP is missing from the server.');
                const {name} = JSON.parse(row.data);
                const label = name.replace(/[^\w.-]/g, '_').slice(0, 100) || 'observatron-session';
                response.writeHead(200, {'Content-Type': 'application/zip', 'Content-Length': file.size,
                    'Content-Disposition': 'attachment; filename="' + label + '-' + id.slice(0, 8) + '.zip"'});
                await pipeline(createReadStream(filename), response);
                return;
            }
            if (method === 'GET' && pathname === '/api/v1/sessions') {
                const sessions = db.prepare(`SELECT id, data,
                    (SELECT coalesce(sum(bytes), 0) FROM uploads WHERE session_id = sessions.id) AS attachmentBytes,
                    (SELECT coalesce(sum(length(CAST(data AS BLOB))), 0) FROM events WHERE session_id = sessions.id) AS eventBytes,
                    (SELECT count(*) FROM events WHERE session_id = sessions.id AND kind != 'session') AS observations,
                    (SELECT count(*) FROM events WHERE session_id = sessions.id AND kind = 'note') AS notes,
                    (SELECT count(*) FROM uploads WHERE session_id = sessions.id AND complete = 1) AS evidence,
                    (SELECT max(time) FROM events WHERE session_id = sessions.id AND kind != 'session') AS lastActivity
                    FROM sessions WHERE deleted = 0 ORDER BY json_extract(data, '$.startedAt') DESC`).all()
                    .map(row => {
                        const session = JSON.parse(row.data);
                        return {...session, id: row.id, bytes: row.attachmentBytes + row.eventBytes,
                            observations: row.observations, notes: row.notes, evidence: row.evidence, lastActivity: row.lastActivity,
                            syncOnline: session.state === 'recording' ? syncHealth.summary(row.id).online : undefined};
                    });
                const stats = await Promise.all(['observatron.sqlite', 'observatron.sqlite-wal', 'observatron.sqlite-shm']
                    .map(name => stat(join(dataDir, name)).catch(() => null)));
                return json(response, {sessions, pairingReady: Boolean(pairingKey), syncHealth: syncHealth.overview(),
                    capturedBytes: sessions.reduce((sum, session) => sum + session.bytes, 0),
                    storageBytes: stats.reduce((sum, item) => sum + (item?.size ?? 0), 0) +
                        db.prepare('SELECT coalesce(sum(bytes), 0) AS bytes FROM uploads').get().bytes});
            }
            const [api, version, collection, sessionId, resource, id, extra] = pathname.split('/').slice(1);
            if (api !== 'api' || version !== 'v1' || collection !== 'sessions' || !uuid.test(sessionId)) fail(404, 'Route not found.');
            if (resource === 'archive' && !id && method === 'POST' && dashboard && localDashboard) {
                return json(response, await archiveSession(sessionId));
            }
            if (resource === 'end' && !id && method === 'POST' && dashboard && localDashboard) {
                return json(response, await endServerSession({sessionId}));
            }
            const session = readSession(sessionId);
            if (resource === 'proxy' && !id && method === 'POST' && bearer) {
                const {action, owner, mode, message} = await readJson(request, 4096) ?? {};
                if (!uuid.test(owner)) fail(400, 'Invalid proxy capture owner.');
                if (action === 'stop') return json(response, await proxyCapture.stop(sessionId, owner));
                if (action === 'status') return json(response, proxyCapture.heartbeat(sessionId, owner));
                if (action === 'error' && typeof message === 'string' && message.trim()) {
                    if (!getRestored.get(sessionId) && !archiving.has(sessionId)) proxyCapture.chromeError(sessionId, owner, message);
                    return json(response, proxyCapture.status(sessionId));
                }
                if (action !== 'start' || !['import', 'live'].includes(mode)) fail(400, 'Choose a valid proxy capture mode.');
                if (readSession(sessionId).state !== 'recording' || getRestored.get(sessionId) || archiving.has(sessionId)) {
                    fail(409, 'Start syncing this session before starting proxy capture.');
                }
                return json(response, await proxyCapture.start(sessionId, {owner, mode, captureBodies: session.captureBodies !== false}));
            }
            if (resource === 'attachments' && uuid.test(id)) {
                if (method === 'PUT' && bearer && /^\d+$/.test(extra || '')) return json(response, await upload(request, sessionId, id, Number(extra)));
                if (method === 'GET' && !extra) {
                    if (!getUpload.get(sessionId, id)?.complete) fail(404, 'Attachment upload is pending.');
                    const asset = JSON.parse(getEvent.get(sessionId, id).data);
                    const types = new Map([['png', 'image/png'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'], ['webm', 'video/webm']]);
                    const extension = asset.filename.split('.').at(-1).toLowerCase();
                    const type = types.get(extension);
                    const filename = encodeURIComponent(asset.filename.split(/[/\\]/).at(-1));
                    const range = readRange(request.headers.range, asset.bytes);
                    if (range === null) {
                        response.setHeader('Content-Range', 'bytes */' + asset.bytes);
                        fail(416, 'Requested bytes are outside this attachment.');
                    }
                    const headers = {'Content-Type': type ?? 'application/octet-stream', 'Accept-Ranges': 'bytes',
                        'Content-Length': range ? range.end - range.start + 1 : asset.bytes,
                        'Content-Disposition': (type ? 'inline' : 'attachment') + "; filename*=UTF-8''" + filename};
                    if (range) headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + asset.bytes;
                    response.writeHead(range ? 206 : 200, headers);
                    await pipeline(createReadStream(join(files, sessionId, id), range), response);
                    return;
                }
            }
            if (!resource && method === 'GET') {
                return json(response, {...describeSession(sessionId, session), pairingReady: Boolean(pairingKey)});
            }
            if (!resource && method === 'DELETE' && dashboard && localDashboard) {
                await withSessionFiles(sessionId, async () => {
                    if (readSession(sessionId).state !== 'finished') fail(409, 'Finish this session before deleting it.');
                    if (proxyCapture.active(sessionId)) fail(409, 'Wait for the proxy capture to stop before deleting this session.');
                    if (hasStagedProxyRequests.get(sessionId)) fail(409, 'Restart Observatron Server to import staged proxy traffic before deleting.');
                    db.exec('BEGIN IMMEDIATE');
                    try {
                        removeLiveSession(sessionId);
                        db.exec('COMMIT');
                    } catch (error) { db.exec('ROLLBACK'); throw error; }
                    await rm(join(files, sessionId), {recursive: true, force: true});
                });
                return json(response, {deleted: true});
            }
            if (method === 'GET' && ['timeline', 'traffic', 'notes'].includes(resource)) {
                if (resource === 'traffic' && url.searchParams.get('match') === '1') {
                    return json(response, listMatchedTraffic(sessionId, url.searchParams));
                }
                if (resource !== 'timeline') url.searchParams.set('kind', resource === 'traffic' ? 'request' : 'note');
                const anchor = resource === 'timeline' && url.searchParams.get('afterCheckpoint');
                const checkpoint = anchor ? readCheckpoint(sessionId, anchor) : undefined;
                return json(response, listEvents(sessionId, url.searchParams, {checkpoint}));
            }
            if (method === 'GET' && resource === 'checkpoints' && !id) {
                return json(response, listEvents(sessionId, url.searchParams, {checkpointsOnly: true, summaries: url.searchParams.get('summary') === '1'}));
            }
            if (method === 'GET' && resource === 'saved-queries' && uuid.test(id) && !extra) {
                return json(response, runSavedQuery(sessionId, id, url.searchParams));
            }
            if (method === 'GET' && resource === 'triage' && !id) return json(response, sessionTriage(sessionId, url.searchParams));
            if (method === 'GET' && resource === 'events' && id && !extra) {
                let eventId;
                try { eventId = decodeURIComponent(id); } catch { fail(400, 'Invalid event ID.'); }
                const row = getEvent.get(sessionId, eventId);
                if (!row) fail(404, 'Timeline entry not found.');
                return json(response, publicEvent(row));
            }
            if (method === 'POST' && resource === 'export' && dashboard && localDashboard) {
                const info = await readJson(request);
                if (!['html', 'md'].includes(info?.format) || !Array.isArray(info?.notes) ||
                    !info.notes.every(note => typeof note === 'string') ||
                    (info.excluded !== undefined && (!Array.isArray(info.excluded) ||
                        !info.excluded.every(note => typeof note === 'string')))) fail(400, 'Choose a format and notes.');
                const selection = new Set(info.notes);
                const excluded = new Set(info.excluded);
                const notes = db.prepare("SELECT * FROM events WHERE session_id=? AND kind='note' ORDER BY time").all(sessionId)
                    .filter(row => info.all === true ? !excluded.has(row.id) : selection.has(row.id)).map(publicEvent);
                const names = new Set(notes.flatMap(({data}) => noteAttachments(data)));
                const attachments = db.prepare("SELECT * FROM events WHERE session_id=? AND kind='attachment'").all(sessionId)
                    .map(publicEvent).filter(event => event.ready && names.has(event.data.filename));
                const archive = archiver('zip');
                const evidencePath = item => 'evidence/' + item.id + '-' + item.data.filename.split(/[/\\]/).at(-1).replace(/[^\w.-]/g, '_');
                const links = new Map(attachments.map(item => [item.data.filename, evidencePath(item)]));
                const content = info.format === 'html' ? reportHtml(session, notes, links) : reportText(session, notes, links);
                response.writeHead(200, {'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="observatron-report.zip"'});
                const transfer = pipeline(archive, response);
                archive.append(Readable.from([content]), {name: 'report.' + info.format});
                for (const item of attachments) archive.file(join(files, sessionId, item.id), {name: evidencePath(item)});
                await Promise.all([archive.finalize(), transfer]);
                return;
            }
            fail(404, 'Route not found.');
        } catch (error) {
            if (response.headersSent) { response.destroy(error); return; }
            if (!error.status) console.error(error);
            json(response, {error: error.status ? error.message : 'Observatron Server could not complete the request.'}, error.status || 500);
        }
    });
    server.on('upgrade', (request, socket, head) => browserControl.upgrade(request, socket, head, host()));
    await new Promise((success, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', success);
    });
    return {url: 'http://' + host(), get key() { return pairingKey; }, async close() {
        browserControl.close();
        await proxyCapture.close();
        return new Promise((success, reject) =>
            server.close(error => { db.close(); if (error) reject(error); else success(); }));
    }};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const {parseArgs} = await import('node:util');
    const {values} = parseArgs({options: {port: {type: 'string'}, 'data-dir': {type: 'string'}, mitmdump: {type: 'string'}}});
    const port = values.port === undefined ? undefined : Number(values.port);
    if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Enter a valid TCP port.');
    const running = await startObservatronServer({port, dataDir: values['data-dir'], mitmdump: values.mitmdump});
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void running.close().catch(console.error));
    console.log('Observatron Server ' + running.url);
    console.log('Open the dashboard to manage extension pairing.');
}
