'use strict';

const captureSessions = new Map();
const captureDomains = {traffic: 'Network', 'network-errors': 'Network', console: 'Runtime'};
const childTargets = {autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
    filter: [{type: 'iframe'}, {type: 'worker'}, {exclude: true}]};

function handleCaptureCommand(request, sender, sendResponse) {
    if (sender.url !== chrome.runtime.getURL('sidepanel/sidepanel.html')) return false;
    const {tabId, kind, action} = request;
    if (!Number.isInteger(tabId) || tabId < 0) return false;
    if (action === 'syncAutomatic') {
        syncAutomaticCapture(tabId).then(report => sendResponse({success: true, report}), error => sendResponse({error: error.message}));
        return true;
    }
    if (!Object.hasOwn(captureDomains, kind) || !['start', 'stop', 'clear'].includes(action)) return false;

    queueCaptureAction(tabId, async session => {
        const report = session.report[kind];
        if (action !== 'clear' && report.automatic) throw new Error('Configure automatic monitoring in Options.');
        if (action === 'start' && !report.running) await startCapture(session, request);
        if (action === 'stop' && report.running) await stopCapture(session, kind);
        if (action === 'clear') {
            if (kind === 'traffic' && session.traffic) session.traffic.revision++;
            report.items.length = 0;
            delete report.recentAutoNotes;
            report.total = 0;
            if (kind === 'network-errors') report.slowTotal = 0;
        }
    }).then(report => sendResponse({success: true, report}), error => sendResponse({error: error.message}));
    return true;
}

function queueCaptureAction(tabId, action) {
    let session = captureSessions.get(tabId);
    if (!session) {
        session = {tabId, queue: Promise.resolve(), write: Promise.resolve(), automatic: {}};
        captureSessions.set(tabId, session);
    }
    const result = session.queue.then(async () => {
        if (session.closed) throw new Error('The monitored tab is closed.');
        if (!session.report) {
            const key = captureReportKey(tabId);
            const saved = await chrome.storage.session.get(key);
            session.report = {...newCaptureReport(), ...saved[key]};
            for (const report of Object.values(session.report)) {
                report.running = false;
                report.automatic = false;
            }
        }
        await action(session);
        await writeCaptureReport(session);
        return session.report;
    });
    session.queue = result.catch(() => {});
    return result;
}

function syncAutomaticCapture(tabId) {
    return queueCaptureAction(tabId, async session => {
        const {observatron = {}} = await chrome.storage.local.get('observatron');
        if (!session.pageUrl) {
            const tab = await chrome.tabs.get(tabId);
            session.pageUrl = tab.pendingUrl || tab.url;
        }
        setCaptureScope(session, observatron);
        if (session.traffic) updateSavedIgnoredUrls(session.traffic, observatron.trafficIgnoredUrls);
        if (session.networkErrors) updateSavedIgnoredUrls(session.networkErrors, observatron.networkErrorsIgnoredUrls);
        for (const [kind, option] of Object.entries(automaticCaptureOptions)) {
            const report = session.report[kind];
            if (!observatron[option]) {
                if (report.automatic) await stopCapture(session, kind);
                report.automatic = false;
                report.output = 'report';
                delete session.automatic[kind];
                continue;
            }
            if (!report.running && !capturePageAllowed(session)) continue;

            const rules = kind === 'traffic' ? await getSavedTrafficRules() : undefined;
            const configuration = rules ? JSON.stringify(rules) : true;
            report.output = observatron[captureOutputOptions[kind]] === 'notes' ? 'notes' : 'report';
            if (report.running && session.automatic[kind] === configuration) continue;
            report.automatic = true;
            session.automatic[kind] = configuration;

            if (report.running && kind !== 'traffic') {
                if (session.networkErrors && kind === 'network-errors') session.networkErrors.ignoredUrls = [];
                continue;
            }
            if (report.running) await stopCapture(session, kind);
            try {
                await startCapture(session, {kind, text: '', includeSaved: true, savedRules: rules}, observatron);
            } catch (error) {
                report.error = rules?.length === 0 ? 'Add saved traffic rules in Options to start automatic monitoring.' : error.message;
            }
        }
    });
}

chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const setting = changes.observatron;
    const toggled = setting && Object.values(automaticCaptureOptions).some(option =>
        Boolean(setting.oldValue?.[option]) !== Boolean(setting.newValue?.[option]));
    const outputChanged = setting && Object.values(captureOutputOptions).some(option =>
        setting.oldValue?.[option] !== setting.newValue?.[option]);
    const slowLimitChanged = setting && setting.oldValue?.networkSlowRequestMs !== setting.newValue?.networkSlowRequestMs;
    const ignoresChanged = setting && Object.values(networkIgnoreOptions).some(key =>
        setting.oldValue?.[key] !== setting.newValue?.[key]);
    const scopeChanged = setting && ['limitObservedDomains', 'observedDomains'].some(key =>
        setting.oldValue?.[key] !== setting.newValue?.[key]);
    if (!toggled && !outputChanged && !slowLimitChanged && !ignoresChanged && !scopeChanged && !changes[savedTrafficRulesKey]) return;
    for (const session of captureSessions.values()) {
        if (scopeChanged) setCaptureScope(session, setting.newValue);
        if (scopeChanged || slowLimitChanged || Object.keys(session.automatic).length || (ignoresChanged && isCaptureDomainActive(session, 'Network'))) {
            void syncAutomaticCapture(session.tabId).catch(() => {});
        }
    }
});

async function startCapture(session, {kind, text, includeSaved, savedRules, ignoredUrls = ''}, savedOptions) {
    const report = session.report[kind];
    if (!report.automatic) report.output = 'report';
    const observatron = savedOptions ?? (await chrome.storage.local.get('observatron')).observatron ?? {};
    const tab = await chrome.tabs.get(session.tabId);
    session.pageUrl = tab.pendingUrl || session.pageUrl || tab.url;
    setCaptureScope(session, observatron);
    if (!capturePageAllowed(session)) throw new Error('This domain is not monitored by Observatron.');

    let rules;
    if (kind === 'traffic') {
        const saved = savedRules ?? (includeSaved ? await getSavedTrafficRules() : []);
        rules = uniqueTrafficRules([...saved, ...parseTrafficRules(text)])
            .map(rule => ({rule, pattern: compileTrafficPattern(rule)}));
        if (!rules.length) throw new Error('Enter a session rule or add saved rules in Options.');
    }

    let networkRun;
    const ignoreOption = networkIgnoreOptions[kind];
    if (ignoreOption) {
        networkRun = {requests: new Map(), ignoredUrls: compileIgnoredUrls(ignoredUrls)};
        updateSavedIgnoredUrls(networkRun, observatron?.[ignoreOption]);
    }

    const isNewConnection = !session.targets;
    const targets = await connectCaptureDebugger(session);
    const root = targets.get('');
    if (!session.rootFrameId) {
        const frame = await sendCaptureCommand(root, 'Page.getFrameTree');
        session.rootFrameId = frame?.frameTree?.frame?.id;
    }
    const domain = captureDomains[kind];
    const enableDomain = !isCaptureDomainActive(session, domain);
    if (kind === 'traffic') session.traffic = {...networkRun, rules, revision: 0};
    else if (kind === 'network-errors') session.networkErrors = networkRun;
    else session.consoleSince = Date.now();

    try {
        if (enableDomain) await chrome.debugger.sendCommand(root, `${domain}.enable`);
        if (session.targets !== targets || session.closed) throw new Error('Chrome ended the debugger session.');
        report.running = true;
        report.error = '';
        if (!report.automatic) {
            if (networkRun) report.ignoredUrls = ignoredUrls;
            if (kind === 'traffic') Object.assign(report, {text, includeSaved});
        }
        if (enableDomain) for (const target of targets.values()) {
            if (target.sessionId) await sendCaptureCommand(target, `${domain}.enable`);
        }
        if (isNewConnection) await sendCaptureCommand(root, 'Target.setAutoAttach', childTargets);
    } catch (error) {
        await stopCapture(session, kind);
        throw error;
    }
}

async function connectCaptureDebugger(session) {
    if (!session.targets) {
        const root = {tabId: session.tabId};
        const tab = await chrome.tabs.get(session.tabId);
        if (!/^https?:\/\//i.test(tab.url || '')) throw new Error('Open an HTTP or HTTPS page to use this feature.');
        await chrome.debugger.attach(root, '1.3');
        session.targets = new Map([['', root]]);
    }
    return session.targets;
}

async function disconnectCaptureDebugger(session) {
    session.targets = undefined;
    session.rootFrameId = undefined;
    await chrome.debugger.detach({tabId: session.tabId}).catch(() => {});
}

async function readCompatibilityScripts(tabId, pageUrl) {
    let result;
    await queueCaptureAction(tabId, async session => {
        await requireObservedPanelTab(tabId, pageUrl);
        const frame = await chrome.webNavigation.getFrame({tabId, frameId: 0});
        const ownsConnection = !session.targets;
        const targets = await connectCaptureDebugger(session);
        const root = targets.get('');
        const parsed = new Map();
        let rootFrameId;
        let enabled = false;
        const collect = (source, method, params) => {
            if (source.tabId !== tabId || source.sessionId || method !== 'Debugger.scriptParsed') return;
            const context = params.executionContextAuxData;
            if (context?.isDefault && context.frameId === rootFrameId && /^https?:\/\//i.test(params.url) &&
                !params.hasSourceURL && !params.isLiveEdit && params.scriptLanguage !== 'WebAssembly') parsed.set(params.scriptId, params);
        };
        chrome.debugger.onEvent.addListener(collect);
        try {
            const tree = await chrome.debugger.sendCommand(root, 'Page.getFrameTree');
            rootFrameId = tree.frameTree.frame.id;
            await chrome.debugger.sendCommand(root, 'Debugger.enable');
            enabled = true;
            const scripts = [];
            let skipped = 0;
            let characters = 0;
            const maxCharacters = 12 * 1024 * 1024;
            for (const {scriptId, url, isModule, startLine, length} of parsed.values()) {
                if (scripts.length >= 120 || characters + length > maxCharacters) {
                    skipped++;
                    continue;
                }
                const {scriptSource} = await sendCaptureCommand(root, 'Debugger.getScriptSource', {scriptId}) ?? {};
                if (typeof scriptSource !== 'string' || characters + scriptSource.length > maxCharacters) {
                    skipped++;
                    continue;
                }
                characters += scriptSource.length;
                scripts.push({url, isModule, line: startLine ? startLine + 1 : undefined, code: scriptSource});
            }
            await requireObservedPanelTab(tabId, pageUrl);
            const current = await chrome.webNavigation.getFrame({tabId, frameId: 0});
            if (current?.documentId !== frame?.documentId || session.targets !== targets) {
                throw new Error('The target page changed or Chrome ended capture. Run the check again.');
            }
            result = {scripts, skipped, documentId: frame?.documentId};
        } finally {
            chrome.debugger.onEvent.removeListener(collect);
            if (session.targets === targets) {
                if (enabled) await sendCaptureCommand(root, 'Debugger.disable');
                if (ownsConnection && session.targets === targets) await disconnectCaptureDebugger(session);
            }
        }
    });
    return result;
}

function capturePageAllowed(session) {
    return session.pageAllowed === true;
}

function clearOutOfScopeCapture(session) {
    globalThis.observatronSyncNetwork?.closeRequests(session, 'The tab left the observation scope');
    if (session.traffic) {
        session.traffic.requests.clear();
        session.traffic.revision++;
    }
    session.networkErrors?.requests.clear();
}

function setCaptureScope(session, settings) {
    session.scopeSettings = settings || {};
    session.pageAllowed = isPageInObservedScope(session.pageUrl, session.scopeSettings);
    if (!capturePageAllowed(session)) clearOutOfScopeCapture(session);
}

function updateCapturePage(tabId, url) {
    const session = captureSessions.get(tabId);
    if (!session || !url || session.pageUrl === url) return;
    const wasAllowed = capturePageAllowed(session);
    session.pageUrl = url;
    setCaptureScope(session, session.scopeSettings);
    if (capturePageAllowed(session) && !wasAllowed) void syncAutomaticCapture(tabId).catch(() => {});
}

async function stopCapture(session, kind) {
    session.report[kind].running = false;
    session.report[kind].error = '';
    if (kind === 'traffic') session.traffic = undefined;
    else if (kind === 'network-errors') session.networkErrors = undefined;
    else session.consoleSince = undefined;
    if (!session.targets) return;

    const domain = captureDomains[kind];
    if (isCaptureDomainActive(session, domain)) return;
    if (isCaptureDomainActive(session, 'Network') || isCaptureDomainActive(session, 'Runtime')) {
        await Promise.all([...session.targets.values()].map(target => sendCaptureCommand(target, `${domain}.disable`)));
    } else {
        await disconnectCaptureDebugger(session);
    }
}

function isCaptureDomainActive(session, domain) {
    if (session.syncCapture) return true;
    return domain === 'Network' ? Boolean(session.traffic || session.networkErrors) : session.consoleSince !== undefined;
}

function updateSavedIgnoredUrls(run, text = '') {
    if (run.savedIgnoreText === text) return;
    run.savedIgnoredUrls = compileIgnoredUrls(text);
    run.savedIgnoreText = text;
}

function shouldIgnoreUrl(run, url) {
    return run.savedIgnoredUrls.some(match => match(url)) || run.ignoredUrls.some(match => match(url));
}

function sendCaptureCommand(target, method, params) {
    return chrome.debugger.sendCommand(target, method, params).catch(() => undefined);
}

function writeCaptureReport(session) {
    clearTimeout(session.flushTimer);
    session.flushTimer = undefined;
    session.write = session.write.catch(() => {}).then(() => {
        if (!session.closed) return chrome.storage.session.set({[captureReportKey(session.tabId)]: session.report});
    });
    return session.write;
}

function addCaptureResults(session, kind, items) {
    if (!items.length || session.closed) return;
    const report = session.report[kind];
    report.total += items.length;
    if (kind === 'network-errors') report.slowTotal = (report.slowTotal ?? 0) + items.filter(item => item.slow).length;
    report.items.unshift(...items.reverse().map(item => ({...item, id: crypto.randomUUID()})));
    report.items.length = Math.min(captureResultLimit, report.items.length);
    scheduleCaptureReportWrite(session);
}

function scheduleCaptureReportWrite(session) {
    if (session.flushTimer === undefined) {
        session.flushTimer = setTimeout(() => {
            writeCaptureReport(session).catch(error => console.warn('Could not update monitor results:', error.message));
        }, 120);
    }
}

function publishCaptureFindings(session, kind, items) {
    if (!items.length || session.closed) return;
    if (kind !== 'console' && session.syncCapture) for (const item of items) {
        const event = recentMonitorEvent(kind, item);
        void globalThis.observatronSync?.record('finding', {...event, title: event.label}, {tabId: session.tabId, time: event.time});
    }
    const report = session.report[kind];
    if (report.output !== 'notes') {
        addCaptureResults(session, kind, items);
        return;
    }

    const recent = report.recentAutoNotes ??= [];
    for (const item of items) {
        const summary = recentMonitorEvent(kind, item);
        recent.unshift(summary);
        const {text, pageUrl, resourceUrl, findingSource, observedAt} = captureFindingNote(kind, item);
        void saveNoteFromMessage(`@AutoNote ${text}`, {
            pageUrl, resourceUrl, tabId: session.tabId,
            metadata: readNoteViewport(session.tabId, pageUrl).then(view => ({...view, findingSource, observedAt}))
        }).catch(error => {
            const index = recent.indexOf(summary);
            if (index !== -1) recent.splice(index, 1);
            report.error = `Could not save an AutoNote. ${error.message}`;
            addCaptureResults(session, kind, [item]);
        });
    }
    recent.length = Math.min(captureResultLimit, recent.length);
    scheduleCaptureReportWrite(session);
}

chrome.tabs.onRemoved.addListener(tabId => {
    globalThis.observatronSyncNetwork?.closed(tabId);
    const session = captureSessions.get(tabId);
    if (session) {
        globalThis.observatronSyncNetwork?.closeRequests(session, 'Tab closed');
        captureSessions.delete(tabId);
        session.closed = true;
        clearTimeout(session.flushTimer);
    }
    Promise.allSettled([session?.queue, session?.write]).then(() =>
        chrome.storage.session.remove(captureReportKey(tabId))).catch(() => {});
});

chrome.debugger.onDetach.addListener(({tabId}, reason) => {
    const session = captureSessions.get(tabId);
    if (!session?.targets) return;
    globalThis.observatronSyncNetwork?.detached(session, reason);
    session.targets = undefined;
    session.rootFrameId = undefined;
    session.traffic = undefined;
    session.networkErrors = undefined;
    session.consoleSince = undefined;
    for (const report of Object.values(session.report)) {
        if (report.running) {
            report.running = false;
            report.error = reason === 'canceled_by_user' ? 'Monitoring cancelled in Chrome.' : 'Chrome ended the debugger session.';
        }
    }
    writeCaptureReport(session).catch(error => console.warn('Could not update monitor status:', error.message));
});

chrome.debugger.onEvent.addListener((source, method, params) => {
    const session = captureSessions.get(source.tabId);
    if (!session?.targets) return;
    if (method === 'Network.requestWillBeSent' && !source.sessionId && params.type === 'Document' &&
        session.rootFrameId && params.frameId === session.rootFrameId) {
        updateCapturePage(source.tabId, params.request.url);
    }
    if (method === 'Target.attachedToTarget') {
        const target = {tabId: source.tabId, sessionId: params.sessionId};
        session.targets.set(target.sessionId, target);
        if (isCaptureDomainActive(session, 'Network')) void sendCaptureCommand(target, 'Network.enable');
        if (isCaptureDomainActive(session, 'Runtime')) void sendCaptureCommand(target, 'Runtime.enable');
        void sendCaptureCommand(target, 'Target.setAutoAttach', childTargets);
    } else if (method === 'Target.detachedFromTarget') {
        session.targets.delete(params.sessionId);
        globalThis.observatronSyncNetwork?.closeRequests(session, 'Frame closed', `${params.sessionId}:`);
        for (const requests of [session.traffic?.requests, session.networkErrors?.requests]) {
            for (const key of requests?.keys() || []) {
                if (key.startsWith(`${params.sessionId}:`)) requests.delete(key);
            }
        }
    } else if (!capturePageAllowed(session)) {
        return;
    } else if (method.startsWith('Network.')) {
        const key = `${source.sessionId || ''}:${params.requestId}`;
        globalThis.observatronSyncNetwork?.network(session, source, method, params, key);
        if (session.traffic) handleNetworkCapture(session, source, method, params, key);
        if (session.networkErrors) handleNetworkError(session, method, params, key);
    } else if (params?.timestamp >= (session.consoleSince ?? Infinity) || params?.timestamp >= (session.syncCapture?.since ?? Infinity)) {
        const item = consoleCaptureResult(method, params);
        if (item && !item.location.startsWith(chrome.runtime.getURL(''))) {
            const captured = {...item, pageUrl: session.pageUrl};
            if (params.timestamp >= (session.syncCapture?.since ?? Infinity)) {
                void globalThis.observatronSync?.record('console', captured, {tabId: session.tabId, time: params.timestamp});
            }
            if (params.timestamp >= (session.consoleSince ?? Infinity)) publishCaptureFindings(session, 'console', [captured]);
        }
    }
});

function handleNetworkCapture(session, source, method, params, key) {
    const run = session.traffic;
    const request = run.requests.get(key);
    if (method === 'Network.requestWillBeSent') {
        if (request && params.redirectResponse) {
            request.response = params.redirectResponse;
            void scanCapturedRequest(session, run, source, params.requestId, request, false);
        }
        run.requests.delete(key);
        const entry = params.request;
        if (!/^https?:\/\//i.test(entry.url) || shouldIgnoreUrl(run, entry.url)) return;
        run.requests.set(key, {url: entry.url, method: entry.method, pageUrl: session.pageUrl || params.documentURL,
            contentType: captureContentType(entry.headers),
            postData: entry.postData === undefined && entry.hasPostData
                ? sendCaptureCommand(source, 'Network.getRequestPostData', {requestId: params.requestId})
                    .then(result => result?.postData)
                : entry.postData});
    } else if (request && method === 'Network.responseReceived') {
        request.response = params.response;
    } else if (request && (method === 'Network.loadingFinished' || method === 'Network.loadingFailed')) {
        run.requests.delete(key);
        const response = request.response;
        const mime = (response?.mimeType || '').split(';')[0].trim().toLowerCase();
        const hasTextBody = method === 'Network.loadingFinished' && response && response.status !== 204 &&
            (!mime || /^text\/|[+/](json|xml|javascript|graphql|x-www-form-urlencoded)$/.test(mime));
        void scanCapturedRequest(session, run, source, params.requestId, request, hasTextBody);
    }
}

function handleNetworkError(session, method, params, key) {
    const run = session.networkErrors;
    const {requests} = run;
    if (method === 'Network.requestWillBeSent') {
        requests.delete(key);
        if (/^https?:\/\//i.test(params.request.url) && !shouldIgnoreUrl(run, params.request.url)) {
            requests.set(key, {method: params.request.method, requestUrl: params.request.url,
                pageUrl: params.documentURL, topPageUrl: session.pageUrl, resourceType: params.type, startedAt: params.timestamp});
        }
        return;
    }

    const request = requests.get(key);
    if (!request) return;
    let problem;
    let slow;
    if (method === 'Network.responseReceived') {
        const {status, statusText} = params.response;
        if (status >= 400 && status < 600) problem = `HTTP ${status}${statusText ? ` ${statusText}` : ''}`;
        else request.statusCode = status;
    } else if (method === 'Network.loadingFailed' && (!params.canceled || params.blockedReason || params.corsErrorStatus)) {
        problem = [params.errorText || 'Request failed', params.blockedReason, params.corsErrorStatus?.corsError]
            .filter(Boolean).join(' · ');
    } else if (method === 'Network.loadingFinished') {
        const limit = networkSlowRequestLimit(session.scopeSettings.networkSlowRequestMs);
        const duration = Math.round((params.timestamp - request.startedAt) * 1000);
        if (limit && Number.isFinite(duration) && duration > limit) {
            slow = true;
            problem = `${duration} ms (limit ${limit} ms)`;
        }
    }
    if (problem || method === 'Network.loadingFinished' || method === 'Network.loadingFailed') requests.delete(key);
    if (!problem || shouldIgnoreUrl(run, request.requestUrl)) return;

    const {startedAt, ...details} = request;
    const item = {...details, resourceType: params.type || request.resourceType, problem, slow, time: new Date().toISOString()};
    publishCaptureFindings(session, 'network-errors', [item]);
}

function captureContentType(headers) {
    return Object.entries(headers || {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
}

async function scanCapturedRequest(session, run, source, requestId, request, readResponse) {
    const revision = run.revision;
    const current = () => !session.closed && session.traffic === run && run.revision === revision && capturePageAllowed(session) &&
        !shouldIgnoreUrl(run, request.url);
    if (!current()) return;
    const url = new URL(request.url);
    const traffic = {method: request.method, resource: `${url.origin}${url.pathname}`, requestUrl: request.url,
        pageUrl: request.pageUrl, time: new Date().toISOString(), statusCode: request.response?.status};
    const body = readResponse ? sendCaptureCommand(source, 'Network.getResponseBody', {requestId}) : undefined;
    const postData = await request.postData;
    if (!current()) return;
    publishCaptureFindings(session, 'traffic', findTrafficMatches(postData,
        {...traffic, direction: 'Request', contentType: request.contentType}, run.rules));

    const response = await body;
    if (current() && response && !response.base64Encoded) {
        publishCaptureFindings(session, 'traffic', findTrafficMatches(response.body, {...traffic, direction: 'Response',
            contentType: captureContentType(request.response.headers) || request.response.mimeType}, run.rules));
    }
}

function findTrafficMatches(body, traffic, rules) {
    if (typeof body !== 'string' || !body) return [];
    const items = [];
    for (const {rule, pattern} of rules) {
        const match = pattern?.exec(body);
        const index = pattern ? (match?.index ?? -1) : body.indexOf(rule.text);
        if (index === -1) continue;

        const lines = body.slice(0, index).split(/\r\n|[\r\n]/);
        const location = `First match at line ${lines.length}, column ${lines.at(-1).length + 1}`;
        const start = Math.max(0, index - 80);
        const matchedLength = match ? match[0].length : rule.text.length;
        const matchEnd = index + matchedLength;
        const highlightEnd = Math.min(matchEnd, index + 120);
        const end = Math.min(body.length, matchEnd + 80);
        const before = `${start ? '…' : ''}${body.slice(start, index)}`;
        const found = matchedLength === 0 ? '[empty match]' :
            `${body.slice(index, highlightEnd)}${highlightEnd < matchEnd ? '…' : ''}`;
        const after = `${body.slice(matchEnd, end)}${end < body.length ? '…' : ''}`;
        items.push({rule, traffic, location, excerpt: {before, found, after}});
    }
    return items;
}

function consoleCaptureResult(method, params) {
    const exception = params.exceptionDetails;
    const isException = method === 'Runtime.exceptionThrown';
    if (!isException && method !== 'Runtime.consoleAPICalled') return;
    const frames = (isException ? exception.stackTrace : params.stackTrace)?.callFrames || [];
    const first = frames[0];
    const url = first?.url || exception?.url || '';
    const line = first?.lineNumber ?? exception?.lineNumber;
    const column = first?.columnNumber ?? exception?.columnNumber;
    const location = url && line !== undefined ? `${url}:${line + 1}:${column + 1}` : url;
    const message = isException
        ? `${exception.text} ${exception.exception?.description?.split('\n')[0] || ''}`.trim()
        : params.args.map(formatConsoleArgument).join(' ');
    const stack = frames.slice(0, 10).map(frame =>
        `${frame.functionName || '(anonymous)'} · ${frame.url}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`).join('\n');
    return {level: isException ? 'JavaScript error' : `console.${params.type === 'warning' ? 'warn' : params.type}`,
        message: message.slice(0, 2000), location, stack: stack.slice(0, 2400), time: new Date(params.timestamp).toISOString()};
}

function formatConsoleArgument(value) {
    if (value.value !== undefined) return String(value.value);
    const description = value.unserializableValue ?? value.description ?? value.type;
    if (!value.preview?.properties.length) return description;
    const properties = value.preview.properties.slice(0, 5).map(property => `${property.name}: ${property.value ?? property.type}`);
    if (value.preview.overflow || value.preview.properties.length > properties.length) properties.push('…');
    return `${description} {${properties.join(', ')}}`;
}
