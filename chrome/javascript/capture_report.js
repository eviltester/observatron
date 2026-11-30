'use strict';

const captureResultLimit = 100;
const captureReportPrefix = 'observatron-capture:';
const captureReportKey = tabId => `${captureReportPrefix}${tabId}`;
const captureResultColors = ['#b91c1c', '#166534', '#1d4ed8', '#6d28d9', '#9a3412', '#0e7490'];
const automaticCaptureOptions = {
    traffic: 'autoTrafficMonitoring',
    'network-errors': 'autoNetworkErrors',
    console: 'autoConsoleLogging'
};
const captureOutputOptions = {
    traffic: 'trafficOutput',
    'network-errors': 'networkErrorsOutput',
    console: 'consoleOutput'
};

function newCaptureReport() {
    return {
        traffic: {running: false, total: 0, items: [], error: '', output: 'report', text: '', includeSaved: true, ignoredUrls: ''},
        'network-errors': {running: false, total: 0, slowTotal: 0, items: [], error: '', output: 'report', ignoredUrls: ''},
        console: {running: false, total: 0, items: [], error: '', output: 'report'}
    };
}

function formatNetworkError({problem, requestUrl, method, pageUrl, resourceType, time, slow, statusCode}) {
    return [
        `${slow ? 'Slow Network Request' : 'Network Error'} · ${problem}`,
        `${method} ${requestUrl}`,
        slow && statusCode && `HTTP ${statusCode}`,
        pageUrl && `Page: ${pageUrl}`,
        resourceType && `Resource type: ${resourceType}`,
        `Observed at ${time}`
    ].filter(Boolean).join('\n');
}

function captureFindingNote(kind, item) {
    if (kind === 'traffic') {
        const {rule, location, traffic: {direction, method, resource, pageUrl, time}} = item;
        const text = [`Traffic Monitor match for ${rule.name}`, `${direction} · ${method} ${resource}`, location,
            `Observed at ${time}`].join('\n');
        return {text, pageUrl, resourceUrl: resource, findingSource: kind, observedAt: time};
    }
    if (kind === 'network-errors') {
        return {text: formatNetworkError(item), pageUrl: item.topPageUrl || item.pageUrl, resourceUrl: item.requestUrl,
            findingSource: kind, observedAt: item.time};
    }
    const {level, message, location, stack, time, pageUrl} = item;
    const text = [`Console Monitor · ${level}`, message, location, `Observed at ${time}`, stack].filter(Boolean).join('\n');
    return {text, pageUrl, findingSource: kind, observedAt: time};
}

function recentMonitorEvent(kind, item) {
    if (kind === 'traffic') {
        const {rule, location, traffic} = item;
        return {source: kind, time: Date.parse(traffic.time), label: `${traffic.direction} · ${traffic.method} · ${rule.name}`,
            pageUrl: traffic.pageUrl, resourceUrl: traffic.resource, detail: location};
    }
    if (kind === 'network-errors') {
        const {problem, requestUrl, method, time, topPageUrl, pageUrl, slow} = item;
        return {source: kind, time: Date.parse(time), label: `${slow ? 'Slow request' : 'Network error'} · ${problem}`,
            pageUrl: topPageUrl || pageUrl, resourceUrl: requestUrl?.split(/[?#]/, 1)[0], detail: method};
    }
    return {source: kind, time: Date.parse(item.time), label: item.level,
        pageUrl: item.pageUrl, resourceUrl: item.location, detail: item.message};
}
