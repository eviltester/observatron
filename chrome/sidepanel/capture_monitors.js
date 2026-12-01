'use strict';

let runPanelMonitorAction;

{
    const traffic = setupMonitor('traffic', 'traffic-matches', 'clear-traffic-matches', 'match', 'matches', renderTrafficMatch);
    const networkErrors = setupMonitor('network-errors', 'network-errors-results', 'clear-network-errors-results',
        'error', 'errors', renderNetworkError);
    const consoleMonitor = setupMonitor('console', 'console-results', 'clear-console-results', 'entry', 'entries', renderConsoleEntry);
    const views = [traffic, networkErrors, consoleMonitor];
    const rulesInput = document.getElementById('traffic-rules');
    const includeSaved = document.getElementById('include-saved-traffic-rules');
    const saveButton = document.getElementById('save-selected-traffic-rules');
    const saveStatus = document.getElementById('traffic-save-status');
    const selected = new Map();
    const drafts = new Map();
    const inspectedTab = chrome.devtools?.inspectedWindow?.tabId;
    let tabId;
    let report = newCaptureReport();
    let loading = true;
    let tabQuery = 0;
    let reportUpdate = 0;
    let saving = false;
    let automaticOptions = {};
    let slowNetworkLimit = 0;
    let optionsLoaded = false;
    let optionsRevision = 0;

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.observatron) {
            ++optionsRevision;
            applyCaptureOptions(changes.observatron.newValue);
        }
        const update = area === 'session' && changes[captureReportKey(tabId)];
        if (update) {
            reportUpdate++;
            applyReport(update.newValue || newCaptureReport(), loading);
        }
    });
    if (inspectedTab === undefined) {
        chrome.tabs.onActivated.addListener(refreshCaptureTab);
        chrome.tabs.onRemoved.addListener(removed => drafts.delete(removed));
    }
    chrome.tabs.onUpdated.addListener((id, change) => {
        if (id === tabId && change.url !== undefined) void syncAutomatic();
    });
    chrome.storage.local.get('observatron').then(({observatron}) => {
        if (!optionsRevision) applyCaptureOptions(observatron);
    }).catch(() => {
        if (!optionsRevision) applyCaptureOptions();
    });
    void refreshCaptureTab();

    function applyCaptureOptions(options = {}) {
        const next = Object.fromEntries(Object.entries(automaticCaptureOptions).map(([kind, key]) =>
            [kind, Boolean(options[key])]));
        const changed = views.some(view => next[view.kind] !== automaticOptions[view.kind]);
        automaticOptions = next;
        slowNetworkLimit = networkSlowRequestLimit(options.networkSlowRequestMs);
        optionsLoaded = true;
        updateViews();
        if (changed) void syncAutomatic();
    }

    async function syncAutomatic() {
        if (tabId === undefined || loading || !views.some(view => automaticOptions[view.kind])) return;
        const target = tabId;
        try {
            const response = await chrome.runtime.sendMessage({method: 'observatronCapture', tabId: target, action: 'syncAutomatic'});
            if (!response?.success) throw new Error(response?.error || 'Could not configure automatic monitoring.');
        } catch (error) {
            if (target !== tabId) return;
            for (const view of views) if (automaticOptions[view.kind]) view.error = error.message;
            updateViews();
        }
    }

    function setupMonitor(kind, listId, clearId, singular, plural, render) {
        const view = {kind, singular, plural, render, rows: new Map(),
            heading: document.querySelector(`#${kind}-monitor .report-heading h2`),
            ignoreInput: document.getElementById(`${kind}-ignored-urls`),
            list: document.getElementById(listId),
            toggle: document.getElementById(`toggle-${kind}-monitor`),
            clear: document.getElementById(clearId),
            status: document.getElementById(`${kind}-status`)};
        view.toggle.addEventListener('click', () => captureAction(view, report[kind].running ? 'stop' : 'start'));
        view.clear.addEventListener('click', () => captureAction(view, 'clear'));
        return view;
    }

    async function refreshCaptureTab() {
        const query = ++tabQuery;
        const id = inspectedTab ?? (await chrome.tabs.query({active: true, currentWindow: true}))[0]?.id;
        if (query !== tabQuery || (!loading && id === tabId)) return;
        if (tabId !== undefined) drafts.set(tabId, {
            traffic: monitorSettings(traffic), 'network-errors': monitorSettings(networkErrors)
        });
        tabId = id;
        loading = id !== undefined;
        report = newCaptureReport();
        for (const view of views) {
            view.operation = undefined;
            view.error = '';
        }
        saveStatus.hidden = true;
        updateViews();
        if (id === undefined) return;

        const update = reportUpdate;
        const key = captureReportKey(id);
        try {
            const saved = await chrome.storage.session.get(key);
            if (query === tabQuery && reportUpdate === update) applyReport(saved[key] || newCaptureReport(), true);
        } catch (error) {
            if (query !== tabQuery || reportUpdate !== update) return;
            for (const view of views) view.error = error.message;
            applyReport(newCaptureReport(), true);
        }
        if (query === tabQuery) void syncAutomatic();
    }

    function monitorSettings(view) {
        if (!view.ignoreInput) return {};
        const ignoredUrls = view.ignoreInput.value;
        return view === traffic ? {text: rulesInput.value, includeSaved: includeSaved.checked, ignoredUrls} : {ignoredUrls};
    }

    function applyReport(next, initialize) {
        next = {...newCaptureReport(), ...next};
        for (const view of views) {
            const {kind} = view;
            const state = next[kind];
            const runningManually = state.running && !state.automatic;
            if (view.ignoreInput && (initialize || (runningManually && !report[kind].running))) {
                const settings = runningManually ? state : drafts.get(tabId)?.[kind] || state;
                view.ignoreInput.value = settings.ignoredUrls ?? '';
                if (view === traffic) {
                    rulesInput.value = settings.text;
                    includeSaved.checked = settings.includeSaved;
                }
            }
            if (state.running !== report[kind].running) view.error = '';
        }
        if (report.traffic.total && !next.traffic.total) saveStatus.hidden = true;
        report = next;
        loading = false;
        updateViews();
    }

    async function captureAction(view, action, overrides = {}, reportError = false) {
        const {kind} = view;
        const operation = {action};
        const target = tabId;
        const update = reportUpdate;
        view.operation = operation;
        view.error = '';
        if (kind === 'traffic' && action === 'clear') saveStatus.hidden = true;
        updateViews();
        try {
            const next = await changeCapture({method: 'observatronCapture', tabId: target, kind, action,
                ...(action === 'start' ? {...monitorSettings(view), ...overrides} : {})});
            if (next && view.operation === operation && target === tabId && reportUpdate === update) applyReport(next, false);
            const state = next?.[kind];
            return state ? {monitor: kind, running: state.running, total: state.total} : {monitor: kind};
        } catch (error) {
            if (view.operation === operation) view.error = error.message;
            if (reportError) throw error;
        } finally {
            if (view.operation === operation) {
                view.operation = undefined;
                updateViews();
            }
        }
    }

    runPanelMonitorAction = async (tab, kind, action, trafficRules) => {
        const view = views.find(item => item.kind === kind);
        if (!view) throw new Error('Choose the Traffic, Network Errors, or Console monitor.');
        if (loading || tabId !== tab.id) throw new Error('Wait for the monitor to load for the authorized page.');
        if (view.operation) throw new Error('This monitor is already updating.');
        if (action !== 'clear' && automaticOptions[kind]) throw new Error('This monitor is managed by Options.');
        return captureAction(view, action, kind === 'traffic' && typeof trafficRules === 'string' ? {text: trafficRules} : {}, true);
    };

    async function changeCapture(request) {
        const {tabId: target, kind, action} = request;
        const key = captureReportKey(target);
        let connectionError;
        for (let attempt = 0; attempt < 2; attempt++) {
            const response = await chrome.runtime.sendMessage(request).catch(error => { connectionError = error; });
            if (response?.error) throw new Error(response.error);
            if (response?.success) return response.report;

            const saved = await chrome.storage.session.get(key);
            const next = saved[key];
            const state = next?.[kind];
            // The report can arrive even if the command reply went to a closed panel.
            if (state && (action === 'clear' ? state.total === 0 : state.running === (action === 'start'))) return next;
        }
        const task = action === 'clear' ? 'clearing the results' : `${action === 'start' ? 'starting' : 'stopping'} monitoring`;
        throw new Error(connectionError?.message || `Chrome did not confirm ${task}. Try again.`);
    }

    function updateViews() {
        for (const view of views) {
            const state = report[view.kind];
            const savesAutoNotes = state.running && state.output === 'notes';
            const slow = view === networkErrors ? state.slowTotal ?? 0 : 0;
            const regular = state.total - slow;
            const countSlow = view === networkErrors && (slowNetworkLimit || slow);
            const count = `${regular} ${savesAutoNotes ? 'reported ' : ''}${regular === 1 ? view.singular : view.plural}` +
                (countSlow ? `, ${slow} slow ${slow === 1 ? 'request' : 'requests'}` : '');
            const headingCount = view.heading.querySelector('.capture-count');
            headingCount.textContent = count;
            headingCount.style.color = monitorTabs.setCount(`${view.kind}-monitor`, state.total, state.items[0]?.id);
            const automatic = automaticOptions[view.kind];
            view.toggle.textContent = automatic ? 'Monitoring On - configure via options'
                : state.running ? 'Stop Monitoring' : 'Start Monitoring';
            view.toggle.disabled = automatic || !optionsLoaded || loading || tabId === undefined || Boolean(view.operation);
            if (view.ignoreInput) view.ignoreInput.readOnly = view.toggle.disabled || state.running;
            view.clear.disabled = state.total === 0 || Boolean(view.operation);
            const status = loading ? 'Loading this tab…' : view.error || state.error ||
                (state.running ? '' : view.operation?.action === 'start' ? 'Starting monitoring…' :
                    automatic ? 'Waiting to start monitoring.' : '');
            const limit = state.total > state.items.length ? `Showing latest ${state.items.length}.` : '';
            const findings = view === networkErrors && slowNetworkLimit ? 'errors and slow requests' : view.plural;
            const output = savesAutoNotes ? `New ${findings} are saved as AutoNotes.` : '';
            view.status.textContent = [status, output, count, limit].filter(Boolean).join(' ');
            updateRows(view, state.items);
        }
        rulesInput.readOnly = loading || automaticOptions.traffic || report.traffic.running || Boolean(traffic.operation);
        includeSaved.disabled = rulesInput.readOnly;
        updateSaveButton();
    }

    function updateRows(view, items) {
        const ids = new Set(items.map(item => item.id));
        for (const [id, row] of view.rows) {
            if (!ids.has(id)) {
                view.rows.delete(id);
                row.remove();
                if (view === traffic) selected.delete(id);
            }
        }
        for (const item of [...items].reverse()) {
            if (!view.rows.has(item.id)) {
                const row = view.render(item);
                view.rows.set(item.id, row);
                view.list.prepend(row);
            }
        }
    }

    saveButton.addEventListener('click', async () => {
        const items = [...selected.entries()];
        const savingTab = tabId;
        saving = true;
        updateSaveButton();
        saveStatus.hidden = false;
        saveStatus.textContent = 'Saving selected rules…';
        try {
            await changeSavedTrafficRules('add', uniqueTrafficRules(items.map(([, rule]) => rule)));
            for (const [id] of items) {
                const checkbox = traffic.rows.get(id)?.querySelector('input');
                if (checkbox) checkbox.checked = false;
                selected.delete(id);
            }
            if (tabId === savingTab && !saveStatus.hidden) saveStatus.textContent = 'Selected rules are saved in Options.';
        } catch {
            if (tabId === savingTab && !saveStatus.hidden) saveStatus.textContent = 'Could not save selected traffic rules.';
        } finally {
            saving = false;
            updateSaveButton();
        }
    });

    function updateSaveButton() {
        saveButton.disabled = saving || selected.size === 0;
    }

    function noteButton(kind, finding) {
        const {text, ...context} = captureFindingNote(kind, finding);
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Add to Note Draft';
        button.addEventListener('click', () => appendToMonitorNoteDraft(text, context));
        return button;
    }

    function renderTrafficMatch(match) {
        const {id, rule, traffic: {direction, method, resource, requestUrl, time, statusCode, contentType}, location, excerpt} = match;
        const item = document.createElement('li');
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.title = formatTrafficRule(rule);
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) selected.set(id, rule);
            else selected.delete(id);
            updateSaveButton();
        });
        const destination = `${direction} · ${method} ${resource}`;
        label.append(checkbox, ` ${rule.name} · ${destination} · ${time} `);

        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = 'Match details';
        const request = document.createElement('p');
        request.textContent = `Request URL: ${requestUrl}`;
        const bodyInfo = document.createElement('p');
        bodyInfo.textContent = [
            `${direction} body`, statusCode > 0 ? `HTTP ${statusCode}` : '', contentType, location
        ].filter(Boolean).join(' · ');
        const snippet = document.createElement('pre');
        const highlight = document.createElement('mark');
        highlight.textContent = excerpt.found;
        snippet.append(excerpt.before, highlight, excerpt.after);
        details.append(summary, request, bodyInfo, snippet);

        item.append(label, noteButton('traffic', match), details);
        return item;
    }

    function renderNetworkError(error) {
        const row = document.createElement('tr');
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        const url = new URL(error.requestUrl);
        const httpStatus = /^HTTP (\d{3})(?:\s+(.*))?$/.exec(error.problem);
        const code = document.createElement('code');
        code.className = 'report-status';
        code.textContent = error.slow ? 'Slow' : httpStatus?.[1] ?? 'Failed';
        row.insertCell().append(code);
        const request = document.createElement('span');
        request.textContent = `${error.method} ${url.host}${url.pathname}`;
        summary.append(request);
        details.append(summary);
        const cell = row.insertCell();
        const reason = httpStatus ? httpStatus[2] : error.problem;
        if (reason) {
            const reasonLabel = document.createElement('span');
            reasonLabel.className = 'network-error-reason';
            reasonLabel.textContent = reason;
            summary.append(reasonLabel);
        }
        const evidence = document.createElement('pre');
        evidence.textContent = formatNetworkError(error);
        details.append(evidence, noteButton('network-errors', error));
        cell.append(details);
        return row;
    }

    function renderConsoleEntry(entry) {
        const {level, message, location, stack, time} = entry;
        const item = document.createElement('li');
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        const preview = message.split('\n')[0].slice(0, 100);
        summary.textContent = `${level} · ${preview}${message.length > preview.length ? '…' : ''}`;
        const source = document.createElement('p');
        source.textContent = [location, time].filter(Boolean).join(' · ');
        const evidence = document.createElement('pre');
        evidence.textContent = [message, stack].filter(Boolean).join('\n\n');
        details.append(summary, source, evidence);
        item.append(details, noteButton('console', entry));
        return item;
    }
}
