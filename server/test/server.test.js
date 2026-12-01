import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { startObservatronServer } from '../server.js';
import { verifySessionArchive, writeSessionArchive } from '../session_archive.js';

function archiveText(zip, filename) {
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const directory = zip.readUInt32LE(end + 16);
    const entries = zip.readUInt16LE(end + 10);
    let offset = directory;
    for (let i = 0; i < entries; i++) {
        const nameLength = zip.readUInt16LE(offset + 28);
        const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
        if (name === filename) {
            const local = zip.readUInt32LE(offset + 42);
            const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
            const content = zip.subarray(start, start + zip.readUInt32LE(offset + 20));
            return (zip.readUInt16LE(offset + 10) === 8 ? inflateRawSync(content) : content).toString('utf8');
        }
        offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    }
    assert.fail('Missing archive entry ' + filename);
}

test('pairs, stores a session, resumes evidence, exports selected notes and deletes the archive', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-server-test-'));
    let server = await startObservatronServer({port: 0, dataDir: directory});
    t.after(async () => {
        await server.close();
        await rm(directory, {recursive: true, force: true});
    });

    const request = (path, options) => fetch(server.url + '/api/v1/' + path, options);
    const headers = () => ({Authorization: 'Bearer ' + server.key});
    const read = async path => {
        const response = await request(path, {headers: headers()});
        assert.equal(response.status, 200);
        return response.json();
    };
    const send = async events => {
        const response = await request('events', {method: 'POST',
            headers: {...headers(), 'Content-Type': 'application/json'}, body: JSON.stringify({events})});
        assert.equal(response.status, 200);
        return response.json();
    };
    async function dashboardHeaders() {
        const login = await request('dashboard', {method: 'POST', headers: {Origin: server.url}});
        assert.equal(login.status, 200);
        return {Origin: server.url, Cookie: login.headers.get('set-cookie').split(';')[0]};
    }

    assert.equal((await request('sessions')).status, 401);
    assert.equal((await request('status', {headers: {...headers(), Origin: 'https://outside.example'}})).status, 403);
    assert.equal((await request('dashboard', {method: 'POST', headers: {Origin: server.url, 'Sec-Fetch-Site': 'cross-site'}})).status, 403);
    assert.equal((await request('dashboard', {method: 'POST'})).status, 403);
    assert.equal((await request('status', {headers: headers()})).status, 401);
    assert.equal(server.key, undefined);
    const initialDashboard = await dashboardHeaders();
    const overview = await (await request('sessions', {headers: initialDashboard})).json();
    assert.deepEqual(overview.sessions, []);
    assert.equal(overview.capturedBytes, 0);
    assert.equal(overview.pairingReady, false);
    const pair = (generate, requestHeaders = initialDashboard) => request('pairing', {method: 'POST',
        headers: requestHeaders, body: JSON.stringify({generate})});
    assert.equal((await pair(true, {Origin: server.url})).status, 401);
    assert.equal((await pair(true, {Origin: 'chrome-extension://' + 'a'.repeat(32), Cookie: initialDashboard.Cookie})).status, 403);
    assert.equal((await pair(false)).status, 409);
    const [key, duplicate] = await Promise.all([pair(true), pair(true)]).then(responses => Promise.all(responses.map(response => response.json())));
    assert.match(key.key, /^[a-f\d]{64}$/);
    assert.equal(duplicate.key, key.key);
    const registration = await read('status');
    const sessionId = randomUUID();
    const fileId = randomUUID();
    const screenshotId = randomUUID();
    const route = 'sessions/' + sessionId;
    for (const page of ['/', '/sessions', '/session/' + sessionId]) {
        const response = await fetch(server.url + page);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /^text\/html/);
        assert.match(await response.text(), /id="session-list-title"/);
    }
    const webpage = 'https://fixture.example/page';
    const filename = 'recording.webm';
    const length = registration.chunkSize + 512;
    const bytes = Buffer.alloc(length, 17);
    const when = Date.now();
    const event = (sequence, kind, id, data, tab) => ({sessionId, id, kind, sequence, time: when, data, tab});
    const session = {name: 'Checkout', charter: 'Try retries', state: 'recording', startedAt: new Date(when).toISOString()};
    const drag = {kind: 'drag', time: when, source: 'user', pageUrl: webpage, selectors: ['#source'],
        drag: {start: {x: 40, y: 80}, end: {x: 140, y: 80}, targetSelectors: ['#target']}};
    const note = {type: 'Bug', text: 'First note', pageUrl: webpage, recordings: [filename], screenshots: ['region.png'],
        recentActivity: {events: [drag]}};
    const first = [
        event(1, 'session', sessionId, session),
        event(2, 'action', 'a', {kind: 'click', pageUrl: webpage}, 'Tab 1'),
        event(3, 'action', 'b', {kind: 'click', pageUrl: webpage}, 'Tab 2'),
        event(4, 'note', 'note-a', note, 'Tab 1'),
        event(5, 'note', 'note-b', {text: 'Second note'}, 'Tab 2'),
        event(6, 'attachment', fileId, {filename, bytes: length}, 'Tab 1'),
        event(7, 'attachment', screenshotId, {filename: 'region.png', bytes: 4}, 'Tab 1'),
        event(8, 'request', 'request-1', {url: 'https://cdn.example/script', pageUrl: webpage, method: 'GET', status: 200}, 'Tab 1')
    ];
    assert.equal((await send(first)).accepted, 8);
    const populated = await read('sessions');
    assert.equal(populated.pairingReady, true);
    assert.equal(populated.sessions[0].observations, 7);
    assert.equal(populated.sessions[0].notes, 2);
    assert.ok(populated.capturedBytes > 0);
    await send([event(9, 'note', 'note-a', {...note, text: 'Edited first note'}, 'Tab 1')]);
    await send(first);
    assert.deepEqual((await read(route + '/notes?q=Edited')).events.map(item => item.title), ['Edited first note']);
    const latest = await read(route + '/timeline?kind=action&limit=1');
    assert.deepEqual(latest.events.map(item => item.tab), ['Tab 2']);
    const older = await read(route + '/timeline?kind=action&limit=1&before=' + latest.next);
    assert.deepEqual(older.events.map(item => item.tab), ['Tab 1']);
    assert.equal((await read(route + '/traffic?tab=Tab%202')).events.length, 0);
    assert.equal((await read(route + '/traffic?url=cdn.example')).events.length, 1);
    assert.equal((await read(route + '/traffic?url=fixture.example')).events.length, 1);
    assert.equal((await request(route, {method: 'DELETE', headers: await dashboardHeaders()})).status, 409);

    const upload = (id, part, body) => request(route + '/attachments/' + id + '/' + part, {method: 'PUT', headers: headers(), body});
    assert.equal((await upload(fileId, 1, bytes.subarray(registration.chunkSize))).status, 409);
    const initial = await upload(fileId, 0, bytes.subarray(0, registration.chunkSize));
    assert.deepEqual(await initial.json(), {complete: false, bytes: registration.chunkSize});
    const serverKey = server.key;
    await server.close();
    server = await startObservatronServer({port: 0, dataDir: directory});
    assert.equal(server.key, serverKey);
    assert.equal((await read('status')).serverId, registration.serverId);
    assert.deepEqual(await (await upload(fileId, 0, bytes.subarray(0, registration.chunkSize))).json(),
        {complete: false, bytes: registration.chunkSize});
    assert.deepEqual(await (await upload(fileId, 1, bytes.subarray(registration.chunkSize))).json(),
        {complete: true, bytes: length});
    assert.equal((await upload(screenshotId, 0, Buffer.from('test'))).status, 200);
    assert.equal((await read('sessions')).sessions[0].evidence, 2);
    const asset = await request(route + '/attachments/' + fileId, {headers: headers()});
    assert.equal(asset.headers.get('content-type'), 'video/webm');
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), bytes);
    const lastBytes = await request(route + '/attachments/' + fileId, {headers: {...headers(), Range: 'bytes=-12'}});
    assert.equal(lastBytes.status, 206);
    assert.deepEqual(Buffer.from(await lastBytes.arrayBuffer()), bytes.subarray(-12));

    const exportHeaders = await dashboardHeaders();
    for (const format of ['html', 'md']) {
        const output = await request(route + '/export', {method: 'POST', headers: exportHeaders,
            body: JSON.stringify({format, all: true, excluded: ['note-b'], notes: []})});
        assert.equal(output.status, 200);
        assert.equal(output.headers.get('content-type'), 'application/zip');
        const archive = Buffer.from(await output.arrayBuffer());
        const document = archiveText(archive, 'report.' + format);
        assert.ok(document.includes('Edited first note'));
        assert.ok(!document.includes('Second note'));
        assert.ok(document.includes('region.png'));
        assert.ok(document.includes('From #source 40, 80 px'));
        assert.ok(document.includes('To #target 140, 80 px'));
        assert.ok(archive.includes('evidence/' + fileId + '-' + filename));
        assert.ok(archive.includes('evidence/' + screenshotId + '-region.png'));
    }
    await send([event(10, 'session', sessionId, {...session, state: 'finished'})]);
    assert.equal((await request(route, {method: 'DELETE', headers: exportHeaders})).status, 200);
    assert.deepEqual((await send(first)).deletedSessions, [sessionId]);
    assert.equal((await request(route, {headers: headers()})).status, 410);
    assert.equal((await read('sessions')).sessions.length, 0);
});

test('opens an existing keyless pairing file and keeps its server identity', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-keyless-test-'));
    const id = randomUUID();
    await writeFile(join(directory, 'pairing.json'), JSON.stringify({serverId: id, key: ''}));
    const server = await startObservatronServer({port: 0, dataDir: directory});
    t.after(async () => {
        await server.close();
        await rm(directory, {recursive: true, force: true});
    });
    const start = await fetch(server.url + '/api/v1/dashboard', {method: 'POST', headers: {Origin: server.url}});
    assert.equal(start.status, 200);
    const pairing = await fetch(server.url + '/api/v1/pairing', {method: 'POST',
        headers: {Origin: server.url, Cookie: start.headers.get('set-cookie').split(';')[0]}, body: JSON.stringify({generate: true})});
    assert.equal(pairing.status, 200);
    const {key} = await pairing.json();
    const status = await fetch(server.url + '/api/v1/status', {headers: {Authorization: 'Bearer ' + key}});
    assert.equal((await status.json()).serverId, id);
});

test('archives a finished session, preserves its complete evidence and removes live data', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-archive-test-'));
    const server = await startObservatronServer({port: 0, dataDir: directory});
    t.after(async () => {
        await server.close();
        await rm(directory, {recursive: true, force: true});
    });
    const request = (path, options) => fetch(server.url + '/api/v1/' + path, options);
    const login = await request('dashboard', {method: 'POST', headers: {Origin: server.url}});
    const dashboard = {Origin: server.url, Cookie: login.headers.get('set-cookie').split(';')[0]};
    const pairing = await request('pairing', {method: 'POST', headers: dashboard, body: JSON.stringify({generate: true})});
    const {key} = await pairing.json();
    const extension = {Authorization: 'Bearer ' + key};
    const id = randomUUID();
    const client = randomUUID();
    const attachment = randomUUID();
    const media = Buffer.from('Archived evidence bytes');
    const at = Date.now();
    const session = {name: 'Archive Checkout', startedAt: new Date(at).toISOString(), state: 'recording', charter: 'Keep the full timeline'};
    const event = (sequence, idOfEvent, kind, data) => ({sessionId: id, id: idOfEvent, sequence, kind, time: at, data});
    const send = async events => {
        const response = await request('events', {method: 'POST', headers: extension, body: JSON.stringify({events})});
        assert.equal(response.status, 200);
        return response.json();
    };
    const pending = [
        event(1, id, 'session', session),
        {...event(2, 'traffic', 'request', {url: 'https://fixture.example/snapshot', responseBody: {text: 'retained test body'}}), tab: 'Tab 1'},
        event(3, attachment, 'attachment', {filename: 'saved.mhtml', bytes: media.length})
    ];
    await send(pending);
    const heartbeat = (entries, files) => request('sync-health', {method: 'POST', headers: extension,
        body: JSON.stringify({clientId: client, sessionId: id, tabs: 1, pending: [{id, entries, files, bytes: files ? media.length : 0}]})});
    const health = async () => (await (await request('sessions/' + id, {headers: dashboard})).json()).syncHealth;
    assert.equal((await heartbeat(2, 1)).status, 200);
    const live = await health();
    assert.equal(live.online, true);
    assert.equal(live.tabs, 1);
    assert.equal(live.pending.entries, 2);
    assert.equal(live.pending.files, 1);
    assert.equal(live.pendingEvidence, 1);
    assert.ok(live.lastUpload > 0);
    assert.equal((await (await request('sessions', {headers: dashboard})).json()).syncHealth.online, 1);
    const clock = new DatabaseSync(join(directory, 'observatron.sqlite'));
    try { clock.prepare('UPDATE sync_clients SET seen_at=? WHERE id=?').run(Date.now() - 76000, client); }
    finally { clock.close(); }
    assert.equal((await health()).online, false);
    const archiveSession = () => request('sessions/' + id + '/archive', {method: 'POST', headers: dashboard});
    assert.equal((await archiveSession()).status, 409);
    await send([event(4, id, 'session', {...session, state: 'finished'})]);
    assert.equal((await archiveSession()).status, 409);
    assert.equal((await request('sessions/' + id, {headers: dashboard})).status, 200);
    assert.equal((await request('sessions/' + id + '/attachments/' + attachment + '/0', {
        method: 'PUT', headers: extension, body: media
    })).status, 200);
    assert.equal((await health()).pendingEvidence, 0);
    assert.equal((await archiveSession()).status, 409);
    await heartbeat(0, 0);
    const response = await archiveSession();
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await response.json();
    assert.equal(saved.sessionId, id);
    assert.equal(saved.events, 3);
    assert.deepEqual(await (await archiveSession()).json(), saved);
    const manifest = await verifySessionArchive(join(directory, 'archives', saved.id + '.zip'));
    assert.deepEqual(manifest.session.data, {...session, state: 'finished'});
    assert.equal(manifest.evidence[0].bytes, media.length);
    const download = await request('archives/' + saved.id + '/download', {headers: dashboard});
    assert.equal(download.status, 200);
    const zip = Buffer.from(await download.arrayBuffer());
    assert.equal(archiveText(zip, 'evidence/' + attachment), media.toString());
    const timeline = archiveText(zip, 'events.ndjson').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(timeline[1].data.responseBody.text, 'retained test body');
    assert.equal(timeline[1].tab, 'Tab 1');
    const archiveList = await (await request('archives', {headers: dashboard})).json();
    assert.deepEqual(archiveList.archives, [saved]);
    assert.equal((await fetch(server.url + '/archives')).status, 200);
    assert.equal((await request('sessions/' + id, {headers: dashboard})).status, 410);
    assert.deepEqual((await send(pending)).deletedSessions, [id]);
    await assert.rejects(access(join(directory, 'evidence', id, attachment)), {code: 'ENOENT'});
    const db = new DatabaseSync(join(directory, 'observatron.sqlite'), {readOnly: true});
    try { assert.equal(db.prepare('SELECT count(*) AS total FROM events WHERE session_id=?').get(id).total, 0); }
    finally { db.close(); }

    const previewRestore = () => request('archives/' + saved.id + '/restore', {method: 'POST', headers: dashboard});
    const finishImport = (token, asCopy = false) => request('imports/' + token, {method: 'POST',
        headers: dashboard, body: JSON.stringify({asCopy})});
    const preview = await previewRestore();
    assert.equal(preview.status, 201);
    const packet = await preview.json();
    assert.equal(packet.events, timeline.length);
    assert.equal(packet.evidence, 1);
    assert.equal((await request('sessions/' + id, {headers: dashboard})).status, 410);
    assert.deepEqual(await (await finishImport(packet.token)).json(), {sessionId: id, duplicate: false});
    const recovered = await request('sessions/' + id + '/attachments/' + attachment, {headers: dashboard});
    assert.deepEqual(Buffer.from(await recovered.arrayBuffer()), media);
    const details = await (await request('sessions/' + id, {headers: dashboard})).json();
    assert.equal(details.charter, session.charter);
    assert.equal(details.imported, true);
    assert.deepEqual((await send([event(7, id, 'session', session)])).deletedSessions, [id]);

    const uploadZip = body => request('imports', {method: 'POST', headers: dashboard, body});
    const duplicate = await (await uploadZip(zip)).json();
    assert.equal(duplicate.existingSession, id);
    assert.deepEqual(await (await finishImport(duplicate.token)).json(), {sessionId: id, duplicate: true});
    assert.equal((await uploadZip(Buffer.from('Invalid ZIP'))).status, 400);

    const competing = {...session, name: 'Different snapshot', state: 'finished'};
    const competingZip = join(directory, 'competing.zip');
    await writeSessionArchive(competingZip, {id: randomUUID(), session: {id, data: competing, sequence: 8},
        events: [event(8, id, 'session', competing)], evidence: []});
    const competingPreview = await (await uploadZip(await readFile(competingZip))).json();
    assert.equal(competingPreview.conflict, true);
    assert.equal((await finishImport(competingPreview.token)).status, 409);
    const copy = await (await finishImport(competingPreview.token, true)).json();
    assert.notEqual(copy.sessionId, id);
    const original = await (await request('sessions/' + id, {headers: dashboard})).json();
    assert.equal(original.name, session.name);
    const copied = await (await request('sessions/' + copy.sessionId, {headers: dashboard})).json();
    assert.equal(copied.name, competing.name);
});

test('groups repeated findings, lists only open bugs, and links to their stored events', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-triage-test-'));
    const server = await startObservatronServer({port: 0, dataDir: directory});
    t.after(async () => {
        await server.close();
        await rm(directory, {recursive: true, force: true});
    });
    const request = (path, options) => fetch(server.url + '/api/v1/' + path, options);
    const login = await request('dashboard', {method: 'POST', headers: {Origin: server.url}});
    const dashboard = {Origin: server.url, Cookie: login.headers.get('set-cookie').split(';')[0]};
    const pairing = await request('pairing', {method: 'POST', headers: dashboard, body: JSON.stringify({generate: true})});
    const {key} = await pairing.json();
    const id = randomUUID();
    const at = Date.now();
    const failure = {status: 500, method: 'GET', url: 'https://example.test/cart?user=first'};
    const rule = {id: 'button-name', help: 'Buttons need accessible names'};
    const rows = [
        [id, 'session', {name: 'Checkout', state: 'finished'}],
        ['http-old', 'request', failure],
        ['http-new', 'request', {...failure, url: 'https://example.test/cart?user=second'}],
        ['http-ok', 'request', {...failure, status: 200}],
        ['console-old', 'console', {level: 'console.error', message: 'Cart failed', location: 'app.js:14:2'}],
        ['console-new', 'console', {level: 'console.error', message: 'Cart failed', location: 'app.js:22:3'}],
        ['review-a', 'review', {title: 'accessibility · violations', reviewId: 'a', entry: rule}],
        ['review-b', 'review', {title: 'accessibility · violations', reviewId: 'b', entry: rule}],
        ['review-summary', 'review', {title: 'accessibility', violations: 2}],
        ['responsive', 'review', {title: 'responsive accessibility · viewports', reviewId: 'r',
            entry: {width: 360, violations: [rule], needsReview: []}}],
        ['match', 'finding', {source: 'traffic', label: 'Response · GET · issue', resourceUrl: 'https://example.test/cart'}],
        ['note-open', 'note', {type: 'bug', status: 'open', text: 'Checkout fails'}],
        ['note-closed', 'note', {type: 'bug', status: 'closed', text: 'Fixed'}]
    ];
    const events = rows.map(([idOfEvent, kind, data], index) => ({
        sessionId: id, id: idOfEvent, kind, data, sequence: index + 1, time: at + index, tab: 'Tab 9'
    }));
    assert.equal((await request('events', {method: 'POST', headers: {Authorization: 'Bearer ' + key},
        body: JSON.stringify({events})})).status, 200);
    const route = 'sessions/' + id;
    const read = async path => {
        const response = await request(route + path, {headers: dashboard});
        assert.equal(response.status, 200);
        return response.json();
    };
    const triage = await read('/triage');
    assert.deepEqual(triage.totals, {http: 2, console: 2, review: 3, monitor: 1});
    assert.deepEqual(triage.bugs.map(bug => bug.id), ['note-open']);
    const filtered = await read('/triage?category=http&q=cart');
    assert.equal(filtered.groups.length, 1);
    const [group] = filtered.groups;
    assert.deepEqual([group.first.id, group.latest.id], ['http-old', 'http-new']);
    const matches = await read('/triage?limit=1&group=' + group.id);
    assert.deepEqual(matches.matches.map(event => event.id), ['http-new']);
    assert.equal(matches.next, 1);
    const older = await read('/triage?offset=' + matches.next + '&group=' + group.id);
    assert.deepEqual(older.matches.map(event => event.id), ['http-old']);
    assert.equal((await read('/events/http-new')).data.url, 'https://example.test/cart?user=second');
    assert.equal((await read('/events/note-open')).data.text, 'Checkout fails');

    const other = randomUUID();
    const next = [
        [other, 'session', {name: 'Checkout next', state: 'finished', environment: {applicationBuild: '42'}}],
        ['http-recurring', 'request', {...failure, url: 'https://example.test/cart?user=third',
            responseBody: {text: 'Unique API text'}}],
        ['http-new', 'request', {status: 503, method: 'POST', url: 'https://example.test/orders'}],
        ['note-new', 'note', {text: 'Checkout fails in the candidate', type: 'note', status: 'closed'}]
    ].map(([idOfEvent, kind, data], index) => ({sessionId: other, id: idOfEvent, kind, data,
        sequence: index + 100, time: at + index + 1000}));
    assert.equal((await request('events', {method: 'POST', headers: {Authorization: 'Bearer ' + key},
        body: JSON.stringify({events: next})})).status, 200);
    const query = async path => {
        const response = await request(path, {headers: dashboard});
        assert.equal(response.status, 200);
        return response.json();
    };
    const newest = await query('search?q=checkout+fails&kind=note&limit=1');
    assert.deepEqual(newest.results.map(row => row.sessionId), [other]);
    const previous = await query('search?q=checkout+fails&kind=note&limit=1&before=' + newest.next);
    assert.deepEqual(previous.results.map(row => row.sessionId), [id]);
    const requestBody = await query('search?q=unique+api&session=' + other);
    assert.equal(requestBody.results[0].excerpt, 'Unique API text');
    const comparison = await query('compare?baseline=' + id + '&candidate=' + other);
    assert.equal(comparison.baseline.openBugs, 1);
    assert.equal(comparison.candidate.environment.applicationBuild, '42');
    assert.deepEqual(comparison.changes.new.map(group => group.resource), ['https://example.test/orders']);
    assert.deepEqual(comparison.changes.recurring.map(group => [group.baseline.count, group.candidate.count]), [[2, 1]]);
    assert.ok(comparison.changes.resolved.some(group => group.category === 'console'));
    assert.equal((await request('compare?baseline=' + id + '&candidate=' + id, {headers: dashboard})).status, 400);
    for (const page of ['/search', '/compare']) assert.equal((await fetch(server.url + page)).status, 200);
    const archived = await request(route + '/archive', {method: 'POST', headers: dashboard});
    assert.equal(archived.status, 200);
    const liveSearch = await query('search?q=checkout+fails&kind=note');
    assert.deepEqual(liveSearch.results.map(row => row.sessionId), [other]);
});
