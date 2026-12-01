'use strict';

let runPagePerformanceReview;

{
    const panel = document.getElementById('performance-review');
    const measure = document.getElementById('measure-page-performance');
    const status = document.getElementById('page-performance-status');
    const results = document.getElementById('page-performance-results');
    const resourceList = document.getElementById('page-performance-resource-list');
    const order = document.getElementById('page-performance-order');
    const resources = document.getElementById('page-performance-resources');
    let report;
    let measuring = false;
    let limits = {};
    let receivedOptionsChange = false;
    let displayedResources;
    let displayedAlerts;
    const reports = watchPanelPageReport(performanceReportKey, value => {
        report = value;
        render();
    });

    function number(value, unit = '') {
        return Number.isFinite(value) ? `${new Intl.NumberFormat(undefined, {maximumFractionDigits: 3}).format(value)}${unit}` : 'Unavailable';
    }

    function bytes(value) {
        if (!Number.isFinite(value)) return 'Unknown';
        return value >= 1024 * 1024 ? number(Math.round(value / 1024 / 1024 * 100) / 100, ' MiB') : number(Math.round(value / 1024 * 10) / 10, ' KiB');
    }

    function renderMeasures(id, items) {
        const list = document.getElementById(id);
        list.replaceChildren();
        for (const [label, text] of items) {
            const term = document.createElement('dt');
            term.textContent = label;
            const detail = document.createElement('dd');
            detail.textContent = text;
            list.append(term, detail);
        }
    }

    function noteButton(text, {url, observedAt} = {}) {
        const {url: pageUrl, viewport} = report;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Add to Note Draft';
        button.addEventListener('click', () => appendToMonitorNoteDraft(text, {
            pageUrl, resourceUrl: url, observedAt, viewport, findingSource: 'performance'
        }));
        return button;
    }

    function renderResources() {
        if (!resourceList.open || !report) return;
        const key = JSON.stringify([report.url, order.value, report.resources]);
        if (displayedResources === key) return;
        displayedResources = key;
        const open = new Set([...resources.querySelectorAll('details[open]')].map(details => details.dataset.resource));
        resources.replaceChildren();
        const sorted = [...report.resources];
        if (order.value === 'duration') sorted.sort((a, b) => b.duration - a.duration);
        for (const item of sorted) {
            const row = resources.insertRow();
            const details = document.createElement('details');
            details.dataset.resource = JSON.stringify([item.url, item.observedAt]);
            details.open = open.has(details.dataset.resource);
            const summary = document.createElement('summary');
            summary.textContent = item.url;
            const metrics = document.createElement('p');
            metrics.textContent = `${performanceResourceLabels[item.kind]} · ${bytes(item.transferred)} transferred`;
            details.append(summary, metrics, noteButton([
                'Performance resource', `URL: ${item.url}`, `Compressed size: ${bytes(item.bytes)}`,
                `Transferred: ${bytes(item.transferred)}`, `Duration: ${number(item.duration, ' ms')}`
            ].join('\n'), item));
            row.insertCell().append(details);
            row.insertCell().textContent = bytes(item.bytes);
            row.insertCell().textContent = number(item.duration, ' ms');
        }
    }

    function render() {
        results.hidden = !report;
        status.textContent = measuring ? 'Reading page performance…' : report
            ? `Metrics from this document visit.${report.startedLate ? ' Measurement started after the document began loading.' : ''}`
            : '';
        if (!report) {
            displayedResources = undefined;
            displayedAlerts = undefined;
            monitorTabs.setCount(panel.id, 0);
            return;
        }
        const {metrics, navigation, resourceCount} = report;
        renderMeasures('page-performance-vitals', ['LCP', 'CLS', 'INP'].map(name => {
            const metric = metrics[name];
            return [name, metric ? `${number(metric.value, name === 'CLS' ? '' : ' ms')} · ${metric.rating.replaceAll('-', ' ')}`
                : name === 'INP' ? 'Awaiting interaction' : 'Awaiting measurement'];
        }));
        renderMeasures('page-performance-navigation', [
            ['Time to first byte', navigation?.ttfb], ['DNS lookup', navigation?.dns], ['Connection', navigation?.connection],
            ['DOMContentLoaded', navigation?.domReady], ['Load', navigation?.load]
        ].map(([label, value]) => [label, number(value, ' ms')]));
        const alerts = report.resources.flatMap(item => {
            const limit = limits[item.kind];
            return Number.isFinite(limit) && limit > 0 && item.bytes > limit * 1024 ? [{item, limit}] : [];
        });
        monitorTabs.setCount(panel.id, alerts.length, alerts.at(-1)?.item.observedAt);
        document.getElementById('page-performance-alerts-status').textContent = Object.values(limits).some(limit => limit > 0)
            ? `${alerts.length} above configured limits.` : 'Set size limits in Options to enable alerts.';
        const key = JSON.stringify([report.url, alerts]);
        if (key !== displayedAlerts) {
            displayedAlerts = key;
            document.getElementById('page-performance-alerts').replaceChildren(...alerts.map(({item, limit}) => {
                const row = document.createElement('li');
                const label = document.createElement('strong');
                label.textContent = `${performanceResourceLabels[item.kind]} · ${bytes(item.bytes)} over ${limit} KiB limit`;
                const address = document.createElement('p');
                address.textContent = item.url;
                row.append(label, address, noteButton(`Resource size alert\n${label.textContent}\nResource: ${item.url}`, item));
                return row;
            }));
        }
        resourceList.querySelector('summary').textContent = `Measured resources (${report.resources.length}${resourceCount > report.resources.length ? ` of ${resourceCount}` : ''})`;
        renderResources();
    }

    runPagePerformanceReview = async (authorizedTab, documentId) => {
        if (measuring) throw new Error('A performance review is already running.');
        measure.disabled = true;
        measuring = true;
        monitorTabs.setRunning(panel.id, true);
        render();
        try {
            const tab = authorizedTab ?? await requireObservedPanelTarget();
            const next = await chrome.tabs.sendMessage(tab.id, {method: 'measurePagePerformance'}, documentId ? {documentId} : {frameId: 0});
            if (next?.error) throw new Error(next.error);
            if (next?.url !== tab.url) throw new Error('The target page changed. Run the check again.');
            await reports.save(tab, next);
            return {metrics: next.metrics, navigation: next.navigation, resourceCount: next.resourceCount};
        } catch (error) {
            status.textContent = `Could not measure the page. ${error.message} Reload the page if the extension was recently updated.`;
            if (authorizedTab) throw error;
        } finally {
            measuring = false;
            measure.disabled = false;
            monitorTabs.setRunning(panel.id, false);
            if (status.textContent === 'Reading page performance…') render();
        }
    };
    measure.addEventListener('click', () => { void runPagePerformanceReview(); });
    resourceList.addEventListener('toggle', renderResources);
    order.addEventListener('change', renderResources);
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.observatron) return;
        receivedOptionsChange = true;
        limits = changes.observatron.newValue?.performanceResourceLimits ?? {};
        render();
    });
    chrome.storage.local.get('observatron').then(({observatron}) => {
        if (receivedOptionsChange) return;
        limits = observatron?.performanceResourceLimits ?? {};
        render();
    }).catch(() => {});
}
