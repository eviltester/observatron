import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebSocket } from 'ws';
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

async function proxyFixture(t, {mitmdump, captureBodies = true} = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-proxy-test-'));
    const server = await startObservatronServer({port: 0, dataDir: directory, mitmdump});
    t.after(async () => {
        await server.close();
        await rm(directory, {recursive: true, force: true});
    });
    const dashboardLogin = await fetch(server.url + '/api/v1/dashboard', {method: 'POST', headers: {Origin: server.url}});
    const dashboard = {Origin: server.url, Cookie: dashboardLogin.headers.get('set-cookie').split(';')[0]};
    const pairing = await fetch(server.url + '/api/v1/pairing', {method: 'POST', headers: dashboard, body: JSON.stringify({generate: true})});
    const auth = {Authorization: 'Bearer ' + (await pairing.json()).key};
    const sessionId = randomUUID();
    const owner = randomUUID();
    const path = server.url + '/api/v1/sessions/' + sessionId;
    const post = (url, data) => fetch(url, {method: 'POST', headers: {...auth, 'Content-Type': 'application/json'},
        body: JSON.stringify(data)});
    const added = await post(server.url + '/api/v1/events', {events: [
        {sessionId, id: sessionId, time: Date.now(), sequence: 1, kind: 'session', data: {name: 'Proxy', state: 'recording', captureBodies}}
    ]});
    assert.equal(added.status, 200);
    return {
        command: (action, mode, client = owner) => post(path + '/proxy', {action, mode, owner: client}),
        putRequests: requests => post(server.url + '/api/v1/events', {events: requests.map((event, index) => ({
            ...event, sessionId, kind: 'request', sequence: index + 2
        }))}),
        dashboard: async (resource = '') => {
            const response = await fetch(path + resource, {headers: dashboard});
            assert.equal(response.status, 200);
            return response.json();
        }
    };
}

test('serves synced captures over authenticated read-only MCP', async t => {
    const dataDir = await mkdtemp(join(tmpdir(), 'observatron-mcp-test-'));
    const server = await startObservatronServer({port: 0, dataDir});
    const endpoint = new URL('/mcp', server.url);
    const client = new Client({name: 'observatron-test', version: '1'});
    t.after(async () => {
        await client.close();
        await server.close();
        await rm(dataDir, {recursive: true, force: true});
    });
    const api = '/api/v1/';
    const post = (route, headers, data) => fetch(server.url + api + route, {method: 'POST',
        headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(data)});
    const origin = {Origin: server.url};
    const login = await post('dashboard', origin);
    const dashboard = {...origin, Cookie: login.headers.get('set-cookie').split(';')[0]};
    assert.equal((await post('mcp-access', origin)).status, 401);
    const access = await post('mcp-access', dashboard);
    assert.equal(access.status, 200);
    const {url, key} = await access.json();
    assert.equal(url, endpoint.href);
    const mcp = {Authorization: 'Bearer ' + key};
    const pairing = await post('pairing', dashboard, {generate: true});
    const extension = {Authorization: 'Bearer ' + (await pairing.json()).key};
    assert.equal((await fetch(endpoint, {headers: extension})).status, 401);
    assert.equal((await fetch(endpoint, {headers: {...mcp, Origin: 'https://example.test'}})).status, 403);
    assert.equal((await post('events', mcp, {events: []})).status, 401);
    const sessionId = randomUUID();
    const time = Date.now();
    const entry = (id, sequence, kind, data) => ({sessionId, id, sequence, time: time + sequence, kind, tab: 'tab-mcp', data});
    const added = await post('events', extension, {events: [
        entry(sessionId, 1, 'session', {name: 'Checkout test', charter: 'Try a failed order', state: 'recording'}),
        entry('checkpoint-before', 2, 'note', {type: 'checkpoint', text: 'Before checkout'}),
        entry('request-1', 3, 'request', {method: 'POST', status: 503, url: 'https://example.test/checkout',
            responseBody: {text: 'Sample server error'.padEnd(8000, '.') + 'End of response'}}),
        entry('checkpoint-after', 4, 'note', {type: 'checkpoint', text: 'After checkout'})
    ]});
    assert.equal(added.status, 200);
    const saved = await post('saved-queries', dashboard, {name: 'Server errors', filters: {kind: 'request', status: '5xx'}});
    assert.equal(saved.status, 201);
    const queryId = (await saved.json()).id;
    await client.connect(new StreamableHTTPClientTransport(endpoint, {requestInit: {headers: mcp}}));
    const {tools} = await client.listTools();
    assert.equal(tools.length, 10);
    assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
    const catalogUrl = server.url + '/api/v1/mcp-tools';
    assert.equal((await fetch(catalogUrl)).status, 401);
    const catalog = await fetch(catalogUrl, {headers: dashboard});
    assert.equal(catalog.status, 200);
    assert.deepEqual((await catalog.json()).read, tools.map(({name, description}) => ({name, description})));
    const options = await client.callTool({name: 'get_options', arguments: {}});
    assert.deepEqual(JSON.parse(options.content[0].text).browsers, []);
    async function call(name, args = {}) {
        const result = await client.callTool({name, arguments: args});
        assert.notEqual(result.isError, true, result.content[0].text);
        return JSON.parse(result.content[0].text);
    }
    assert.equal((await call('list_sessions')).sessions[0].id, sessionId);
    assert.equal((await call('get_session', {sessionId})).charter, 'Try a failed order');
    assert.equal((await call('list_checkpoints', {sessionId})).events.length, 2);
    assert.equal((await call('list_session_events', {sessionId, afterCheckpoint: 'checkpoint-before'})).events[0].id, 'request-1');
    assert.equal((await call('search_events', {q: 'Sample server error'})).results[0].id, 'request-1');
    assert.equal((await call('list_saved_queries')).queries[0].id, queryId);
    assert.deepEqual((await call('run_saved_query', {sessionId, queryId, fromCheckpoint: 'checkpoint-before',
        toCheckpoint: 'checkpoint-after'})).events.map(event => event.id), ['request-1']);
    const eventId = 'request-1';
    assert.equal((await call('get_event', {sessionId, eventId})).data.responseBody.text, undefined);
    const firstBody = (await call('get_event', {sessionId, eventId, includeBodies: true})).data.responseBody;
    assert.match(firstBody.text, /^Sample server error/);
    const lastBody = (await call('get_event', {sessionId, eventId, includeBodies: true, bodyOffset: firstBody.nextOffset})).data.responseBody;
    assert.equal(lastBody.text, 'End of response');
    assert.equal(lastBody.nextOffset, null);
});

test('writes notes directly and relays actions only to a paired browser with controls enabled', async t => {
    const dataDir = await mkdtemp(join(tmpdir(), 'observatron-mcp-write-test-'));
    const server = await startObservatronServer({port: 0, dataDir});
    const client = new Client({name: 'observatron-write-test', version: '1'});
    const socketUrl = server.url.replace(/^http:/, 'ws:') + '/api/v1/browser-channel';
    const extensionOrigin = 'chrome-extension://' + 'a'.repeat(32);
    t.after(async () => {
        await client.close();
        await server.close();
        await rm(dataDir, {recursive: true, force: true});
    });
    const post = (route, headers, data) => fetch(server.url + '/api/v1/' + route, {method: 'POST',
        headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(data)});
    const origin = {Origin: server.url};
    const login = await post('dashboard', origin);
    const dashboard = {...origin, Cookie: login.headers.get('set-cookie').split(';')[0]};
    assert.equal((await post('mcp-write-access', origin)).status, 401);
    const access = await post('mcp-write-access', dashboard);
    const {url, key} = await access.json();
    const paired = await post('pairing', dashboard, {generate: true});
    const {key: pairingKey} = await paired.json();
    const sendEvents = events => post('events', {Authorization: 'Bearer ' + pairingKey}, {events});
    const sessionId = randomUUID();
    const session = {sessionId, id: sessionId, time: Date.now(), sequence: 1, kind: 'session',
        data: {name: 'Test', state: 'recording'}};
    assert.equal((await sendEvents([session])).status, 200);
    await client.connect(new StreamableHTTPClientTransport(new URL(url), {requestInit: {headers: {Authorization: 'Bearer ' + key}}}));
    const call = (name, args) => client.callTool({name, arguments: args});
    async function read(name, args) {
        const result = await call(name, args);
        assert.notEqual(result.isError, true, result.content[0]?.text);
        return JSON.parse(result.content[0].text);
    }
    const {tools} = await client.listTools();
    assert.equal(tools.find(tool => tool.name === 'create_note').annotations.readOnlyHint, false);
    const {read: readTools, write: extraTools} = await (await fetch(server.url + '/api/v1/mcp-tools', {headers: dashboard})).json();
    assert.deepEqual([...readTools, ...extraTools], tools.map(({name, description}) => ({name, description})));
    assert.equal((await post('events', {Authorization: 'Bearer ' + key}, {events: [session]})).status, 401);
    const targetId = randomUUID();
    const action = {targetId, action: 'start_region_recording'};
    assert.equal((await call('run_browser_action', action)).isError, true);
    const requestId = randomUUID();
    const input = {sessionId, text: 'Fix the checkout button', type: 'bug', requestId};
    const created = await read('create_note', input);
    assert.equal(created.note.status, 'open');
    assert.equal(created.eventId, (await read('create_note', input)).eventId);
    assert.equal((await read('get_session', {sessionId})).totals.note, 1);
    const badSocket = new WebSocket(socketUrl, {origin: extensionOrigin});
    await once(badSocket, 'open');
    badSocket.send(JSON.stringify({type: 'hello', key}));
    assert.equal((await once(badSocket, 'close'))[0], 1008);
    const socket = new WebSocket(socketUrl, {origin: extensionOrigin});
    await once(socket, 'open');
    async function send(message) {
        const pending = once(socket, 'message');
        socket.send(JSON.stringify(message));
        return JSON.parse((await pending)[0].toString());
    }
    assert.equal((await send({type: 'hello', key: pairingKey})).type, 'ready');
    const browserId = randomUUID();
    const browserOptions = {browserId, options: {sidepanelTheme: 'system'}};
    socket.send(JSON.stringify({type: 'options', ...browserOptions}));
    await send({type: 'ping'});
    assert.deepEqual((await read('get_options', {browserId})).browsers, [browserOptions]);
    const notes = await send({type: 'notes', sessionId, after: 0});
    assert.deepEqual(notes.notes, [created.note]);
    const notice = once(socket, 'message');
    const closed = await read('update_note', {sessionId, eventId: created.eventId, status: 'closed', closingNote: 'Fixed in staging'});
    assert.deepEqual(JSON.parse((await notice)[0].toString()), {type: 'note', sessionId, note: closed.note});
    assert.equal(closed.note.mcpRevision, 2);
    assert.equal((await sendEvents([{sessionId, id: created.eventId, time: Date.now(), sequence: 10, kind: 'note',
        data: created.note}])).status, 200);
    assert.equal((await read('get_event', {sessionId, eventId: created.eventId})).data.status, 'closed');
    assert.equal((await read('list_browser_controls', {sessionId})).targets.length, 0);
    const target = {id: targetId, sessionId, tab: 'Tab 1 · tester', url: 'https://example.test/checkout'};
    socket.send(JSON.stringify({type: 'controls', target}));
    await send({type: 'ping'});
    const enabled = (await read('list_browser_controls', {sessionId})).targets;
    assert.deepEqual(enabled.map(({actions, ...entry}) => entry), [{...target, browserId}]);
    assert.ok(enabled[0].actions.includes('start_region_recording'));
    const command = once(socket, 'message');
    const receipt = await read('run_browser_action', action);
    assert.equal(receipt.state, 'pending');
    assert.equal(JSON.parse((await command)[0].toString()).action, 'start_region_recording');
    assert.equal((await call('run_browser_action', action)).isError, true);
    socket.send(JSON.stringify({type: 'result', id: receipt.id, result: {state: 'recording'}}));
    await send({type: 'ping'});
    assert.equal((await read('get_browser_command', {commandId: receipt.id})).result.state, 'recording');
    const settingsCommand = once(socket, 'message');
    const update = await read('update_options', {targetId, options: {sidepanelTheme: 'dark'}});
    assert.deepEqual(JSON.parse((await settingsCommand)[0].toString()).args, {options: {sidepanelTheme: 'dark'}});
    socket.send(JSON.stringify({type: 'options', browserId, options: {sidepanelTheme: 'dark'}}));
    socket.send(JSON.stringify({type: 'result', id: update.id, result: {updated: ['sidepanelTheme']}}));
    await send({type: 'ping'});
    assert.equal((await read('get_options', {browserId})).browsers[0].options.sidepanelTheme, 'dark');
    socket.send(JSON.stringify({type: 'controls'}));
    await send({type: 'ping'});
    assert.equal((await call('run_browser_action', action)).isError, true);
    assert.equal((await call('update_options', {targetId, options: {sidepanelTheme: 'light'}})).isError, true);
    const availablePage = {id: randomUUID(), tab: target.tab, url: target.url};
    socket.send(JSON.stringify({type: 'controls', target: availablePage}));
    await send({type: 'ping'});
    assert.deepEqual((await read('list_browser_controls', {})).targets, [
        {...availablePage, browserId, actions: ['start_session']}
    ]);
    assert.equal((await call('run_browser_action', {targetId: availablePage.id, action: 'take_screenshot'})).isError, true);
    const startCommand = once(socket, 'message');
    const start = await read('run_browser_action', {targetId: availablePage.id, action: 'start_session', session: {label: 'e-primer'}});
    assert.equal(start.state, 'pending');
    assert.equal(JSON.parse((await startCommand)[0].toString()).args.session.label, 'e-primer');
    const endNotice = once(socket, 'message');
    const ended = await read('end_session', {sessionId});
    assert.equal(ended.state, 'finished');
    assert.deepEqual(JSON.parse((await endNotice)[0].toString()), {type: 'session-ended', sessionId, endedAt: ended.endedAt});
    assert.equal((await sendEvents([{...session, sequence: 11}, {sessionId, id: 'pending-action', kind: 'action',
        sequence: 12, time: Date.now(), data: {title: 'Pending browser action'}}])).status, 200);
    const afterUpload = await read('get_session', {sessionId});
    assert.equal(afterUpload.state, 'finished');
    assert.equal(afterUpload.endedAt, ended.endedAt);
    assert.equal(afterUpload.totals.action, 1);
    const heartbeat = await post('sync-health', {Authorization: 'Bearer ' + pairingKey}, {
        clientId: browserId, sessionId, tabs: 0, pending: []
    });
    assert.equal((await heartbeat.json()).endedAt, ended.endedAt);

    const orphanId = randomUUID();
    assert.equal((await sendEvents([{...session, id: orphanId, sessionId: orphanId}])).status, 200);
    assert.equal((await post('sessions/' + orphanId + '/end', origin)).status, 401);
    const firstStop = await post('sessions/' + orphanId + '/end', dashboard);
    assert.equal(firstStop.status, 200);
    const stopped = await firstStop.json();
    assert.equal(stopped.state, 'finished');
    assert.equal((await read('end_session', {sessionId: orphanId})).endedAt, stopped.endedAt);
    socket.close();
});

test('distinguishes capture recovery, subsequent traffic and the recorded session finish', async t => {
    const dataDir = await mkdtemp(join(tmpdir(), 'observatron-gaps-test-'));
    const server = await startObservatronServer({port: 0, dataDir});
    t.after(async () => { await server.close(); await rm(dataDir, {recursive: true, force: true}); });
    const base = server.url + '/api/v1/';
    const sessionId = randomUUID();
    const login = await fetch(base + 'dashboard', {method: 'POST', headers: {Origin: server.url}});
    const dashboard = {Origin: server.url, Cookie: login.headers.get('set-cookie').split(';')[0]};
    const pairing = await fetch(base + 'pairing', {method: 'POST', headers: dashboard, body: JSON.stringify({generate: true})});
    const {key} = await pairing.json();
    const start = Date.parse('2026-12-01T12:46:42Z');
    const event = (id, sequence, after, kind, data, tab) => ({sessionId, id, sequence, time: start + after, kind, data, tab});
    const response = await fetch(base + 'events', {method: 'POST', headers: {Authorization: 'Bearer ' + key},
        body: JSON.stringify({events: [
            event(sessionId, 1, 450000, 'session', {name: 'Gap timing', state: 'finished',
                startedAt: new Date(start).toISOString(), endedAt: new Date(start + 450000).toISOString()}),
            event('chrome-ended', 2, 3000, 'capture-gap', {title: 'Chrome ended capture on this tab'}, 'first-tab'),
            event('chrome-resumed', 3, 3500, 'capture-gap', {gapType: 'chrome-tab', resumedAt: start + 8500}, 'second-tab'),
            event('proxy-tls', 4, 46000, 'capture-gap', {title: 'mitmproxy capture gap'}),
            event('proxy-request', 5, 46031, 'request', {source: 'mitmproxy', status: 200}, 'first-tab')
        ]})});
    assert.equal(response.status, 200);
    const list = await fetch(base + 'sessions/' + sessionId + '/timeline?kind=capture-gap', {headers: dashboard});
    const {events} = await list.json();
    const gap = id => events.find(event => event.id === id).gap;
    assert.deepEqual(gap('chrome-ended'), {timestampLabel: 'Gap started at', sessionEndedAt: start + 450000, elapsedMs: 447000});
    assert.deepEqual(gap('chrome-resumed'), {timestampLabel: 'Gap started at', resumedAt: start + 8500, durationMs: 5000});
    assert.deepEqual(gap('proxy-tls'), {timestampLabel: 'Detected at', nextTrafficAt: start + 46031});
});

test('matches unique traffic pairs before applying tab, source, search, time and pagination filters', async t => {
    const {putRequests, dashboard} = await proxyFixture(t);
    const time = Date.now();
    const url = 'https://fixture.example/checkout?q=Blue';
    const data = {method: 'GET', url, status: 200};
    const request = (id, offset, details, tab) => ({id, time: time + offset, data: {...data, ...details}, tab});
    const proxy = (id, offset, details) => request(id, offset, {...details, source: 'mitmproxy'});
    const sent = await putRequests([
        request('chrome-match', 100, {url: url + '#changed', pageUrl: 'https://fixture.example/pay'}, 'Tab 1'),
        proxy('proxy-match', 120, {responseBody: {state: 'retained', text: 'Unique proxy evidence'}}),
        request('chrome-ambiguous-1', 1000, {}, 'Tab 1'),
        request('chrome-ambiguous-2', 1010, {}, 'Tab 2'),
        proxy('proxy-ambiguous', 1020),
        request('chrome-conflict', 2100, {}, 'Tab 1'),
        proxy('proxy-conflict', 2120, {status: 500}),
        request('chrome-cached', 3000, {fromDiskCache: true}, 'Tab 1'),
        proxy('proxy-cached', 3020),
        request('chrome-different-method', 4000, {method: 'POST'}, 'Tab 1'),
        proxy('proxy-different-method', 4020),
        request('chrome-late', 5000, {}, 'Tab 1'),
        proxy('proxy-late', 5501),
        request('chrome-case', 7000, {url: url.toLowerCase()}, 'Tab 1'),
        proxy('proxy-case', 7020)
    ]);
    assert.equal(sent.status, 200);

    const ids = result => result.events.map(event => event.id);
    assert.equal((await dashboard('/traffic')).events.length, 15);
    const matched = await dashboard('/traffic?match=1');
    assert.equal(matched.events.length, 14);
    const combined = matched.events.find(event => event.id === 'chrome-match');
    assert.equal(combined.tab, 'Tab 1');
    assert.equal(combined.data.pageUrl, 'https://fixture.example/pay');
    assert.equal(combined.data.responseBody.text, 'Unique proxy evidence');
    assert.deepEqual(combined.match, {chromeId: 'chrome-match', proxyId: 'proxy-match', differenceMs: 20});
    assert.deepEqual(matched.events.filter(event => event.match).map(event => event.id), ['chrome-match']);
    assert.deepEqual(ids(await dashboard('/traffic?match=1&source=mitmproxy&tab=Tab+1')), ['chrome-match']);
    assert.deepEqual(ids(await dashboard('/traffic?match=1&source=mitmproxy&tab=Tab+2')), []);
    assert.deepEqual(ids(await dashboard('/traffic?match=1&source=chrome&q=unique+proxy')), ['chrome-match']);
    assert.deepEqual(ids(await dashboard('/traffic?match=1&source=mitmproxy&url=%2Fpay')), ['chrome-match']);
    assert.deepEqual(ids(await dashboard('/traffic?match=1&from=' + (time + 101) + '&to=' + (time + 120))), []);
    const first = await dashboard('/traffic?match=1&limit=1');
    assert.deepEqual(ids(first), ['proxy-case']);
    assert.deepEqual(ids(await dashboard('/traffic?match=1&before=' + first.next)), ids(matched).slice(1));
    assert.equal((await dashboard('/events/proxy-match')).tab, null);
});

test('reports a missing mitmdump executable to the client and dashboard', async t => {
    const {command, dashboard} = await proxyFixture(t, {mitmdump: join(tmpdir(), randomUUID(), 'mitmdump')});
    const response = await command('start', 'live');
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Install mitmproxy/);
    for (let attempt = 0; attempt < 50 && (await dashboard()).proxyCapture.state !== 'error'; ++attempt) await delay(20);
    assert.match((await dashboard()).proxyCapture.error, /Install mitmproxy/);
    assert.match((await dashboard('/timeline?kind=capture-gap')).events[0].data.detail, /Install mitmproxy/);
});

test('imports proxy capture on stop or shows it live with source labels and redaction', {
    skip: spawnSync('mitmdump', ['--version'], {windowsHide: true}).status !== 0
}, async t => {
    const {command, dashboard} = await proxyFixture(t);
    const fixture = createServer((req, res) => {
        res.writeHead(503, {'content-type': 'application/json', 'content-encoding': 'gzip', 'set-cookie': 'session=hidden-cookie'});
        res.end(gzipSync(JSON.stringify({problem: 'Unavailable', password: 'hidden-password'})));
    }).listen(0, '127.0.0.1');
    t.after(() => fixture.close());
    await once(fixture, 'listening');
    const visit = port => new Promise((resolve, reject) => {
        const host = '127.0.0.1:' + fixture.address().port;
        httpRequest({host: '127.0.0.1', port, path: 'http://' + host + '/checkout?token=hidden-token',
            headers: {host}}, response => {
            response.resume();
            response.once('end', () => resolve(response.statusCode));
        }).once('error', reject).end();
    });
    for (const mode of ['live', 'import']) {
        const response = await command('start', mode);
        assert.equal(response.status, 200, await response.clone().text());
        const run = await response.json();
        assert.equal(run.state, 'capturing');
        assert.equal((await command('stop', undefined, randomUUID())).status, 409);
        assert.equal(await visit(run.port), 503);
        for (let attempt = 0; attempt < 50 && (await dashboard()).proxyCapture.entries !== 1; ++attempt) await delay(20);
        assert.equal((await dashboard()).proxyCapture.entries, 1);
        assert.equal((await dashboard('/traffic?source=mitmproxy')).events.length, 1);
        const stopped = await command('stop');
        assert.equal((await stopped.json()).state, 'complete');
    }
    const {events} = await dashboard('/traffic?source=mitmproxy');
    assert.equal(events.length, 2);
    assert.equal((await dashboard('/traffic?source=chrome')).events.length, 0);
    for (const event of events) {
        assert.equal(event.tab, null);
        assert.equal(event.data.responseHeaders['set-cookie'], '[redacted]');
        assert.equal(JSON.parse(event.data.responseBody.text).password, '[redacted]');
        assert.equal(new URL(event.data.url).searchParams.get('token'), '[redacted]');
    }
});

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

test('lists checkpoint notes and pages through subsequent activity on the originating tab', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-checkpoint-test-'));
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
    const sessionId = randomUUID();
    const at = Date.now();
    const pageUrl = 'https://example.test/checkout';
    const rows = [
        [sessionId, 'session', -10, {name: 'Checkout', state: 'recording'}],
        ['same-time-before', 'action', 0, {pageUrl}, 'Tab 1'],
        ['checkpoint', 'note', 0, {type: 'checkpoint', text: 'Before checkout', pageUrl}, 'Tab 1'],
        ['same-time-after', 'action', 0, {pageUrl}, 'Tab 1'],
        ['other-tab', 'action', 1, {pageUrl}, 'Tab 2'],
        ['request', 'request', 2, {status: 500, url: pageUrl}, 'Tab 1'],
        ['console', 'console', 2, {message: 'Checkout failed'}, 'Tab 1'],
        ['unscoped', 'note', 3, {type: 'checkpoint', text: 'For all tabs'}],
        ['regular-note', 'note', 4, {type: 'note', text: 'After checkout'}],
        ['late-before', 'action', -1, {pageUrl}, 'Tab 1']
    ];
    const events = rows.map(([id, kind, offset, data, tab], index) => ({
        sessionId, id, kind, sequence: index + 1, time: at + offset, data, tab
    }));
    assert.equal((await request('events', {method: 'POST', headers: {Authorization: 'Bearer ' + key},
        body: JSON.stringify({events})})).status, 200);
    const read = async path => {
        const response = await request('sessions/' + sessionId + path, {headers: dashboard});
        assert.equal(response.status, 200);
        return response.json();
    };
    const ids = result => result.events.map(event => event.id);
    assert.deepEqual(ids(await read('/checkpoints')), ['unscoped', 'checkpoint']);
    assert.deepEqual(ids(await read('/notes')), ['regular-note', 'unscoped', 'checkpoint']);
    const timeline = '/timeline?afterCheckpoint=checkpoint';
    const first = await read(timeline + '&limit=1');
    assert.deepEqual(ids(first), ['same-time-after']);
    assert.deepEqual(ids(await read(timeline + '&after=' + first.next)), ['request', 'console']);
    assert.deepEqual(ids(await read(timeline + '&kind=console')), ['console']);
    assert.deepEqual(ids(await read('/timeline?afterCheckpoint=unscoped')), ['regular-note']);
    assert.equal((await request('sessions/' + sessionId + '/timeline?afterCheckpoint=regular-note', {headers: dashboard})).status, 404);
});

test('persists and reuses named queries over whole sessions and bounded checkpoint ranges', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'observatron-saved-query-test-'));
    let server = await startObservatronServer({port: 0, dataDir: directory});
    t.after(async () => {
        await server.close();
        await rm(directory, {recursive: true, force: true});
    });
    const request = (path, options) => fetch(server.url + '/api/v1/' + path, options);
    async function login() {
        const response = await request('dashboard', {method: 'POST', headers: {Origin: server.url}});
        return {Origin: server.url, Cookie: response.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json'};
    }
    let dashboard = await login();
    const save = (path, definition, method = 'POST') => request(path, {method, headers: dashboard, body: JSON.stringify(definition)});
    const {key} = await (await save('pairing', {generate: true})).json();
    const definition = {name: 'Checkout failures', filters: {url: '/checkout', status: '5XX', minBytes: 250}};
    const created = await save('saved-queries', definition);
    assert.equal(created.status, 201);
    const query = await created.json();
    assert.deepEqual(query.filters, {url: '/checkout', kind: 'request', status: '5xx', minBytes: 250});
    assert.equal((await save('saved-queries', {...definition, name: 'checkout failures'})).status, 409);
    assert.equal((await save('saved-queries', {name: 'Invalid status', filters: {status: 'abc'}})).status, 400);

    const sessionId = randomUUID();
    const secondSessionId = randomUUID();
    const good = {url: 'https://fixture.example/checkout', status: 500, encodedBytes: 500};
    const checkpoint = {type: 'checkpoint', text: 'Marker'};
    const session = {state: 'finished', name: 'Checkout'};
    const rows = [
        [sessionId, 'session', session],
        ['before', 'request', good, 'Tab 1'],
        ['start', 'note', checkpoint, 'Tab 1'],
        ['match', 'request', good, 'Tab 1'],
        ['tab-2', 'request', good, 'Tab 2'],
        ['missing-size', 'request', {...good, encodedBytes: undefined}, 'Tab 1'],
        ['different-url', 'request', {...good, url: 'https://fixture.example/cart'}, 'Tab 1'],
        ['success', 'request', {...good, status: 200}, 'Tab 1'],
        ['second-match', 'request', {...good, status: 503, encodedBytes: 250}, 'Tab 1'],
        ['end', 'note', checkpoint, 'Tab 1'],
        ['after', 'request', good, 'Tab 1'],
        ['cross-tab-end', 'note', checkpoint, 'Tab 2'],
        [secondSessionId, 'session', session, undefined, secondSessionId],
        ['other-session', 'request', good, 'Tab 1', secondSessionId]
    ];
    const at = Date.now();
    const events = rows.map(([id, kind, data, tab, source = sessionId], index) => ({
        id, kind, data, tab, sessionId: source, time: at + index, sequence: index + 1
    }));
    assert.equal((await request('events', {method: 'POST', headers: {Authorization: 'Bearer ' + key},
        body: JSON.stringify({events})})).status, 200);
    await server.close();
    server = await startObservatronServer({port: 0, dataDir: directory});
    dashboard = await login();
    const read = async path => {
        const response = await request(path, {headers: dashboard});
        assert.equal(response.status, 200);
        return response.json();
    };
    const run = 'sessions/' + sessionId + '/saved-queries/' + query.id;
    const ids = result => result.events.map(event => event.id);
    assert.deepEqual((await read('saved-queries')).queries, [query]);
    assert.deepEqual(ids(await read(run)), ['after', 'second-match', 'tab-2', 'match', 'before']);
    assert.deepEqual(ids(await read('sessions/' + secondSessionId + '/saved-queries/' + query.id)), ['other-session']);
    const range = run + '?fromCheckpoint=start&toCheckpoint=end';
    const first = await read(range + '&limit=1');
    assert.deepEqual(ids(first), ['match']);
    assert.deepEqual(ids(await read(range + '&after=' + first.next)), ['second-match']);
    assert.deepEqual(ids(await read(run + '?fromCheckpoint=start&toCheckpoint=cross-tab-end')), ['match', 'tab-2', 'second-match', 'after']);
    assert.equal((await request(run + '?fromCheckpoint=end&toCheckpoint=start', {headers: dashboard})).status, 400);
    assert.equal((await request(run + '?fromCheckpoint=start&toCheckpoint=missing', {headers: dashboard})).status, 404);

    const queryPath = 'saved-queries/' + query.id;
    const edited = await save(queryPath, {...definition, name: 'Checkout 503', filters: {status: '503'}, revision: query.revision}, 'PUT');
    assert.equal(edited.status, 200);
    assert.equal((await request(run + '?revision=1', {headers: dashboard})).status, 409);
    assert.deepEqual(ids(await read(run)), ['second-match']);
    assert.equal((await request(queryPath + '?revision=2', {method: 'DELETE', headers: dashboard})).status, 200);
    assert.deepEqual((await read('saved-queries')).queries, []);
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
