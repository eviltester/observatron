import { randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

export const browserActions = [
    'take_screenshot', 'take_element_screenshot', 'capture_region', 'save_page',
    'start_region_recording', 'start_element_recording', 'stop_recording',
    'review_accessibility', 'review_responsive_accessibility', 'review_html_comments', 'review_broken_links', 'review_broken_images',
    'review_performance', 'review_html_validation', 'review_javascript_compatibility', 'start_monitor', 'stop_monitor', 'clear_monitor',
    'show_hud', 'hide_hud', 'start_observing', 'stop_observing', 'start_session', 'edit_session',
    'pause_sync', 'resume_sync', 'finish_sync'
];
const actionsBeforeSync = ['start_session'];
const uuid = /^[a-f0-9-]{36}$/i;
const commandTimeout = 120_000;

function fault(status, message) {
    return Object.assign(new Error(message), {status});
}

export function createBrowserControl({authenticate, readNotes}) {
    const gateway = new WebSocketServer({noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false});
    const clients = new Map();
    const commands = new Map();

    function send(socket, message) {
        if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 1024 * 1024) return false;
        socket.send(JSON.stringify(message));
        return true;
    }

    function finish(command, state, values) {
        clearTimeout(command.timer);
        const {socket, timer, ...entry} = command;
        commands.set(entry.id, {...entry, state, ...values});
        const expiry = setTimeout(() => commands.delete(entry.id), 10 * 60_000);
        expiry.unref();
    }

    gateway.on('connection', socket => {
        let authenticated = false;
        const authTimer = setTimeout(() => socket.close(1008, 'Authentication required'), 5_000);
        authTimer.unref();
        socket.on('error', () => socket.terminate());
        socket.on('close', () => {
            clearTimeout(authTimer);
            clients.delete(socket);
            for (const command of commands.values()) {
                if (command.socket === socket) finish(command, 'unknown', {error: 'The browser disconnected before reporting the result.'});
            }
        });
        socket.on('message', (raw, binary) => {
            try {
                if (binary) throw fault(400, 'JSON messages are required.');
                const message = JSON.parse(raw.toString());
                if (!authenticated) {
                    if (message.type !== 'hello' || !authenticate(message.key)) throw fault(401, 'Extension pairing failed.');
                    authenticated = true;
                    clearTimeout(authTimer);
                    clients.set(socket, {target: undefined, watching: new Set()});
                    send(socket, {type: 'ready'});
                    return;
                }
                if (message.type === 'ping') return send(socket, {type: 'pong'});
                if (message.type === 'options' && uuid.test(message.browserId) && message.options &&
                    typeof message.options === 'object' && !Array.isArray(message.options)) {
                    clients.get(socket).settings = {browserId: message.browserId, options: message.options};
                    return;
                }
                if (message.type === 'controls') {
                    const target = message.target;
                    const valid = uuid.test(target?.id) && (target.sessionId === undefined || uuid.test(target.sessionId)) &&
                        typeof target.tab === 'string' && target.tab.length <= 100 &&
                        typeof target.url === 'string' && target.url.length <= 2048 && /^https?:\/\//i.test(target.url);
                    clients.get(socket).target = valid ? {id: target.id, sessionId: target.sessionId, tab: target.tab, url: target.url} : undefined;
                    return;
                }
                if (message.type === 'notes' && uuid.test(message.sessionId) && Number.isSafeInteger(message.after) && message.after >= 0) {
                    clients.get(socket).watching.add(message.sessionId);
                    const result = readNotes(message.sessionId, message.after);
                    return send(socket, {type: 'notes', sessionId: message.sessionId, ...result});
                }
                if (message.type === 'result') {
                    const command = commands.get(message.id);
                    if (command?.socket === socket) {
                        const error = typeof message.error === 'string' && message.error.slice(0, 1000);
                        finish(command, error ? 'failed' : 'completed', error ? {error} : {result: message.result});
                    }
                }
            } catch {
                socket.close(1008, 'Invalid extension control message');
            }
        });
    });

    return {
        upgrade(request, socket, head, authority) {
            if (request.url !== '/api/v1/browser-channel' || request.headers.host !== authority ||
                !/^chrome-extension:\/\/[a-p]{32}$/.test(request.headers.origin ?? '') || gateway.clients.size >= 16) {
                socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
                return;
            }
            gateway.handleUpgrade(request, socket, head, ws => gateway.emit('connection', ws));
        },
        notify(sessionId, note) {
            for (const [socket, client] of clients) {
                if (client.watching.has(sessionId)) send(socket, {type: 'note', sessionId, note});
            }
        },
        targets(sessionId) {
            return [...clients.values()].flatMap(({target, settings}) => {
                if (!target || (sessionId && target.sessionId !== sessionId)) return [];
                const actions = target.sessionId ? browserActions : actionsBeforeSync;
                return [{...target, browserId: settings?.browserId, actions}];
            });
        },
        notifySessionEnded(sessionId, endedAt) {
            for (const [socket, client] of clients) {
                if (client.target?.sessionId === sessionId || client.watching.has(sessionId)) {
                    send(socket, {type: 'session-ended', sessionId, endedAt});
                }
            }
        },
        options({browserId}) {
            const browsers = [...clients.values()].flatMap(({settings}) => settings && (!browserId || settings.browserId === browserId)
                ? [settings] : []);
            return browsers.length ? {browsers} : {browsers, message: 'No paired extension is reporting options. Check that Chrome and Observatron are running.'};
        },
        run({targetId, action, ...args}) {
            const match = [...clients].find(([, client]) => client.target?.id === targetId);
            if (!match) throw fault(409, 'In Observatron Options → Local Server, enable MCP controls and open a monitored tab.');
            const [socket, {target}] = match;
            if (!target.sessionId && action !== 'update_options' && !actionsBeforeSync.includes(action)) {
                throw fault(409, 'Start a synced session on this browser before running this action.');
            }
            if ([...commands.values()].some(command => command.socket === socket)) throw fault(409, 'An Observatron browser action is already running.');
            if (commands.size >= 256) throw fault(429, 'Too many browser actions. Wait and try again.');
            const id = randomUUID();
            const receipt = {id, targetId, sessionId: target.sessionId, action, state: 'pending'};
            if (!send(socket, {type: 'command', id, targetId, action, args})) throw fault(503, 'The browser control channel is unavailable.');
            const command = {...receipt, socket, timer: setTimeout(() =>
                finish(command, 'unknown', {error: 'The browser did not report a result in time. Check Observatron before retrying.'}), commandTimeout)};
            command.timer.unref();
            commands.set(id, command);
            return receipt;
        },
        status(id) {
            const entry = commands.get(id);
            if (!entry) throw fault(404, 'Browser action not found or its result expired.');
            const {socket, timer, ...receipt} = entry;
            return receipt;
        },
        close() {
            for (const socket of gateway.clients) socket.terminate();
            gateway.close();
        }
    };
}
