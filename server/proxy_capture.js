import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync, inflateSync, zstdDecompressSync } from 'node:zlib';
import '../chrome/javascript/sync_redaction.js';

const {syncRedactText, syncRedactUrl, syncRedactValue, syncTextBody} = globalThis.observatronSyncRedaction;
const addon = fileURLToPath(new URL('./mitmproxy_capture.py', import.meta.url));
const leaseMs = 90000;
const decodeBody = {gzip: gunzipSync, deflate: inflateSync, br: brotliDecompressSync, zstd: zstdDecompressSync};

function proxyError(status, message) {
    return Object.assign(new Error(message), {status});
}

function proxyMessage(message, captureBodies) {
    const headers = syncRedactValue(Object.fromEntries((message?.headers ?? []).map(([name, value]) => [name.toLowerCase(), value])));
    let text = message?.text;
    let omitted = message?.omitted;
    if (captureBodies && message?.encoded) {
        try {
            const decoded = decodeBody[message.encoding](Buffer.from(message.encoded, 'base64'), {maxOutputLength: 128 * 1024});
            const charset = /charset\s*=\s*["']?([^"'\s;]+)/i.exec(message.mime)?.[1];
            try { text = new TextDecoder(charset).decode(decoded); }
            catch { text = decoded.toString('utf8'); }
        } catch { omitted = true; }
    }
    const body = captureBodies && omitted ? {state: 'omitted', reason: 'Body exceeded the capture limit or could not be decoded'}
        : syncTextBody(text, message?.mime, captureBodies);
    return {headers, body};
}

function requestEvent(sessionId, message, captureBodies) {
    const url = new URL(message.url);
    if (!['http:', 'https:'].includes(url.protocol) || !Number.isFinite(message.time) || typeof message.id !== 'string') return;
    const request = proxyMessage(message.request, captureBodies);
    const response = proxyMessage(message.response, captureBodies);
    return {
        sessionId, id: 'mitm-' + message.id, sequence: 1, kind: 'request', time: message.time,
        data: {
            source: 'mitmproxy', url: syncRedactUrl(message.url), method: message.method,
            status: message.status ?? undefined, statusText: message.statusText ? syncRedactText(message.statusText) : undefined,
            result: message.error ? 'Failed' : message.status >= 300 && message.status < 400 && response.headers.location ? 'Redirect' : 'Completed',
            detail: message.error ? syncRedactText(message.error) : undefined,
            duration: Number.isFinite(message.duration) ? Math.max(0, Math.round(message.duration)) : undefined,
            encodedBytes: message.encodedBytes ?? undefined,
            requestHeaders: request.headers, requestBody: request.body,
            responseHeaders: response.headers, responseBody: response.body
        }
    };
}

export function createProxyCapture({command = 'mitmdump', store, importStaged, reportError}) {
    const runs = new Map();
    const summaries = new Map();
    let closing = false;

    function rememberError(id, mode, entries, message) {
        const error = syncRedactText(message).slice(0, 500);
        if (summaries.get(id)?.error !== error) reportError(id, error);
        summaries.set(id, {state: 'error', mode, entries, error});
    }

    function status(id) {
        const run = runs.get(id);
        if (!run) return summaries.get(id) ?? {state: 'off'};
        const {state, port, mode, entries, error, warning} = run;
        return {state, port, mode, entries, error, warning};
    }

    function stopRun(run) {
        if (!run.stopping) {
            run.stopping = true;
            run.state = 'stopping';
            run.child.stdin.end('stop\n');
            run.killTimer = setTimeout(() => run.child.kill(), 5000);
            run.killTimer.unref();
        }
        return run.finished;
    }

    async function start(id, {owner, mode, captureBodies}) {
        if (closing) throw proxyError(503, 'Observatron Server is shutting down.');
        const previous = runs.get(id);
        if (previous) {
            if (previous.owner !== owner) throw proxyError(409, 'Another Chrome profile is using mitmproxy for this session.');
            if (!previous.stopping && previous.mode === mode) {
                previous.until = Date.now() + leaseMs;
                await previous.ready;
                return status(id);
            }
            await stopRun(previous);
            return start(id, {owner, mode, captureBodies});
        }

        const child = spawn(command, ['--quiet', '--mode', 'regular@127.0.0.1:0', '-s', addon], {
            windowsHide: true, env: {...process.env, OBSERVATRON_PROXY_BODIES: captureBodies ? '1' : '0'}
        });
        const run = {child, owner, mode, state: 'starting', until: Date.now() + leaseMs, entries: 0, warnings: new Set()};
        runs.set(id, run);
        const ready = Promise.withResolvers();
        const finished = Promise.withResolvers();
        run.ready = ready.promise;
        run.finished = finished.promise;
        const launchTimer = setTimeout(() => {
            run.error = 'mitmdump did not report a listening port.';
            ready.reject(proxyError(503, run.error));
            void stopRun(run);
        }, 10000);
        launchTimer.unref();

        child.stdin.on('error', () => {});
        let launchDetail = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', chunk => {
            if (!run.port && launchDetail.length < 500) launchDetail += chunk.slice(0, 500 - launchDetail.length);
        });
        child.on('error', error => {
            run.error = error.code === 'ENOENT' ? 'Install mitmproxy or configure the mitmdump executable on the server.'
                : 'Observatron could not start mitmdump.';
            ready.reject(proxyError(503, run.error));
        });
        const output = createInterface({input: child.stdout, crlfDelay: Infinity});
        output.on('line', line => {
            if (!line.startsWith('OBSERVATRON ')) return;
            try {
                const message = JSON.parse(line.slice('OBSERVATRON '.length));
                if (message.type === 'ready' && Number.isInteger(message.port) && message.port > 0 && message.port <= 65535) {
                    if (run.stopping) return;
                    clearTimeout(launchTimer);
                    summaries.delete(id);
                    run.port = message.port;
                    run.state = 'capturing';
                    ready.resolve();
                } else if (message.type === 'warning' && run.port && !run.warnings.has(message.message)) {
                    run.warning = syncRedactText(message.message).slice(0, 500);
                    run.warnings.add(message.message);
                    reportError(id, run.warning);
                } else if (message.type === 'flow' && run.port) {
                    const event = requestEvent(id, message, captureBodies);
                    if (event) {
                        store(event, mode === 'import');
                        run.entries++;
                    }
                }
            } catch {
                run.error = 'Observatron could not store a proxy request. Review the captured traffic for gaps.';
                void stopRun(run);
            }
        });
        child.on('close', code => {
            clearTimeout(launchTimer);
            clearTimeout(run.killTimer);
            output.close();
            try {
                if (mode === 'import') importStaged(id);
            } catch {
                run.error = 'Proxy traffic is staged. Restart Observatron Server to retry importing it.';
            }
            if (!run.port && !run.error) run.error = ['mitmdump failed to start.', syncRedactText(launchDetail).trim()].filter(Boolean).join(' ');
            if (!run.stopping || code !== 0) run.error ??= 'mitmdump stopped unexpectedly. Captured entries were kept.';
            if (!run.port) ready.reject(proxyError(503, run.error ?? 'mitmdump could not open a local listening port.'));
            runs.delete(id);
            if (run.error) rememberError(id, mode, run.entries, run.error);
            else summaries.set(id, {state: 'complete', mode, entries: run.entries});
            finished.resolve(status(id));
        });
        await run.ready;
        return status(id);
    }

    const timer = setInterval(() => {
        for (const run of runs.values()) if (run.until <= Date.now()) void stopRun(run);
    }, 5000);
    timer.unref();

    return {
        start, status, active: id => runs.has(id),
        stopSession(id) {
            const run = runs.get(id);
            return run ? stopRun(run) : status(id);
        },
        heartbeat(id, owner) {
            const run = runs.get(id);
            if (run) {
                if (run.owner !== owner) throw proxyError(409, 'Another Chrome profile is using mitmproxy for this session.');
                run.until = Date.now() + leaseMs;
            }
            return status(id);
        },
        chromeError(id, owner, message) {
            if (runs.has(id) && runs.get(id).owner !== owner) return;
            const {mode, entries, error} = status(id);
            if (!error) rememberError(id, mode, entries, message);
        },
        stop(id, owner) {
            const run = runs.get(id);
            if (!run) return status(id);
            if (run.owner !== owner) throw proxyError(409, 'Another Chrome profile is using mitmproxy for this session.');
            return stopRun(run);
        },
        async close() {
            closing = true;
            clearInterval(timer);
            await Promise.all([...runs.values()].map(stopRun));
        }
    };
}
