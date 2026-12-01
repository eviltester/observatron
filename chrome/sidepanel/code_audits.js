'use strict';

function validateRenderedHtml(markup) {
    return new Promise((resolve, reject) => {
        const frame = document.createElement('iframe');
        const id = crypto.randomUUID();
        frame.hidden = true;
        frame.src = chrome.runtime.getURL('sandbox/html-validation.html');
        const timer = setTimeout(() => finish(new Error('HTML validation timed out.')), 20000);

        function finish(error, result) {
            clearTimeout(timer);
            window.removeEventListener('message', receive);
            frame.remove();
            if (error) reject(error);
            else resolve(result);
        }

        function receive(event) {
            if (event.source !== frame.contentWindow || event.origin !== 'null' || event.data?.id !== id) return;
            const {error, findings, total} = event.data;
            finish(error && new Error(error), {findings, total});
        }

        window.addEventListener('message', receive);
        frame.addEventListener('load', () => frame.contentWindow.postMessage({id, markup}, '*'), {once: true});
        frame.addEventListener('error', () => finish(new Error('The HTML validator could not load.')), {once: true});
        document.body.append(frame);
    });
}

async function scanHtmlValidation(tab) {
    const [{result, documentId}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => {
        const doctype = document.doctype ? `${new XMLSerializer().serializeToString(document.doctype)}\n` : '';
        return {url: location.href, markup: doctype + document.documentElement.outerHTML};
    }});
    if (result?.url !== tab.url) throw new Error('The target page changed. Run the check again.');
    if (result.markup.length > 3 * 1024 * 1024) throw new Error('The rendered HTML exceeds the validator’s 3 Mi-character limit.');
    const report = await validateRenderedHtml(result.markup);
    return {...report, documentId};
}

function runEsCheck(scripts, targets) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(chrome.runtime.getURL('vendor/page-audits/compatibility.min.js'));
        const timeout = setTimeout(() => finish(new Error('ES Check timed out.')), 45000);
        function finish(error, value) {
            clearTimeout(timeout);
            worker.terminate();
            if (error) reject(error);
            else resolve(value);
        }
        worker.addEventListener('message', event => finish(null, event.data), {once: true});
        worker.addEventListener('error', event => finish(new Error(event.message || 'ES Check stopped unexpectedly.')), {once: true});
        worker.postMessage({scripts, targets});
    });
}

async function scanBrowserCompatibility(tab) {
    const {observatron} = await chrome.storage.local.get('observatron');
    const targets = compatibilityTargets(observatron?.compatibilityBrowserVersions ?? getDefaultOptions().compatibilityBrowserVersions);
    if (!targets.length) throw new Error('Set at least one minimum browser version in Options.');
    const {report: {scripts, skipped, documentId}} = await sendPanelAction('readCompatibilityScripts', tab);
    const {findings, checked, unparsed} = await runEsCheck(scripts, targets);
    const unique = [...new Map(findings.map(finding => [JSON.stringify(finding), finding])).values()];
    return {findings: unique.slice(0, 200), total: unique.length, checked, skipped: skipped + unparsed, targets, documentId};
}

const runPanelCodeAudits = new Map();

for (const panel of document.querySelectorAll('[data-code-audit]')) {
    const kind = panel.dataset.codeAudit;
    const html = kind === 'html-validation';
    const scan = panel.querySelector('[data-run-audit]');
    const clear = panel.querySelector('[data-clear-results]');
    const status = panel.querySelector('[role="status"]');
    const findings = panel.querySelector('[data-audit-findings]');
    let running = false;
    let current;
    const reports = watchPanelPageReport(html ? htmlValidationReportKey : compatibilityReportKey, render);

    function render(report) {
        current = report;
        findings.replaceChildren();
        clear.disabled = !report || running;
        monitorTabs.setCount(panel.id, report?.total ?? 0, report?.observedAt);
        if (!report) {
            status.textContent = '';
            return;
        }
        if (html) {
            status.textContent = `${report.total} ${report.total === 1 ? 'finding' : 'findings'} in the rendered HTML.`;
        } else {
            const targets = report.targets.map(({name, version}) => `${compatibilityBrowserLabels[name]} ${version}`).join(', ');
            const skipped = report.skipped ? ` ${report.skipped} unavailable or skipped.` : '';
            status.textContent = `${report.total} potential issues in ${report.checked} checked scripts for ${targets}.${skipped}`;
        }
        if (report.findings.length < report.total) status.textContent += ` Showing the first ${report.findings.length}.`;
        findings.append(...report.findings.map(finding => renderFinding(report, finding)));
    }

    function renderFinding(report, finding) {
        const row = document.createElement('li');
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        const evidence = document.createElement('p');
        let title, text, resourceUrl;
        if (html) {
            const {message, severity, ruleId, line, column, snippet} = finding;
            title = `${severity === 2 ? 'Error' : 'Warning'} · ${message}`;
            text = `HTML validation · ${title}\n${ruleId || 'Parser'} · Line ${line}, column ${column} in rendered HTML`;
            evidence.textContent = `${ruleId || 'Parser'} · Line ${line}, column ${column} in rendered HTML`;
            details.append(summary, evidence);
            if (snippet) {
                const code = document.createElement('pre');
                code.textContent = snippet;
                details.append(code);
                text += `\n\n${snippet}`;
            }
            if (finding.selector) text += `\n${formatNoteLocator({pageUrl: report.url, selectors: [finding.selector]})}`;
        } else {
            const {feature, browsers, url, line} = finding;
            const browserText = browsers.map(({name, version, requiredVersion}) => {
                const label = `${compatibilityBrowserLabels[name]} ${version}`;
                return requiredVersion ? `${label} (support from ${requiredVersion})` : label;
            }).join(', ');
            resourceUrl = url;
            title = `${feature} · ${browserText}`;
            evidence.textContent = line ? `${url} · Inline script at line ${line}` : url;
            text = `Potential browser compatibility issue · ${title}\nScript: ${evidence.textContent}`;
            details.append(summary, evidence);
        }
        summary.textContent = title;
        const add = document.createElement('button');
        add.type = 'button';
        add.textContent = 'Add to Note Draft';
        add.addEventListener('click', () => appendToMonitorNoteDraft(text, {
            pageUrl: report.url, resourceUrl, findingSource: kind, observedAt: report.observedAt,
            viewport: report.viewport, zoom: report.zoom
        }));
        details.append(add);
        row.append(details);
        return row;
    }

    const runAudit = async authorizedTab => {
        if (running) throw new Error('This review is already running.');
        running = true;
        scan.disabled = true;
        render();
        status.textContent = html ? 'Validating rendered HTML…' : 'Checking scripts against browser targets…';
        monitorTabs.setRunning(panel.id, true);
        try {
            const tab = authorizedTab ?? await requireObservedPanelTarget();
            const result = await (html ? scanHtmlValidation(tab) : scanBrowserCompatibility(tab));
            const observedAt = new Date().toISOString();
            const viewport = await readNoteViewport(tab.id, tab.url);
            const frame = await chrome.webNavigation.getFrame({tabId: tab.id, frameId: 0});
            if (frame?.documentId !== result.documentId || frame?.url !== tab.url) {
                throw new Error('The target page changed. Run the check again.');
            }
            await reports.save(tab, {...result, ...viewport, url: tab.url, observedAt});
            return {findings: result.total, checked: result.checked, skipped: result.skipped};
        } catch (error) {
            status.textContent = `Could not complete the review. ${error.message}`;
            if (authorizedTab) throw error;
        } finally {
            running = false;
            scan.disabled = false;
            clear.disabled = !current;
            monitorTabs.setRunning(panel.id, false);
        }
    };
    scan.addEventListener('click', () => { void runAudit(); });
    runPanelCodeAudits.set(kind, runAudit);

    clear.addEventListener('click', async () => {
        scan.focus();
        try {
            await reports.clear();
        } catch (error) {
            status.textContent = `Could not clear the review. ${error.message}`;
        }
    });
}
