'use strict';

{
    const metrics = {};
    let settings;
    let manual = false;
    let started = false;
    let startedLate = false;
    let pending;

    function canMeasure() {
        return settings && (manual || settings.onPageLoadPerformanceReview) && isPageInObservedScope(location.href, settings);
    }

    function scheduleSnapshot() {
        if (!canMeasure() || pending) return;
        pending = setTimeout(() => {
            pending = undefined;
            if (canMeasure()) void chrome.runtime.sendMessage({method: 'publishPerformanceReport', report: snapshot()}).catch(() => {});
        }, 350);
    }

    function classifyResource({contentType, initiatorType, name}) {
        const mime = contentType?.toLowerCase() ?? '';
        const path = new URL(name).pathname.toLowerCase();
        if (/(?:\/|\+)json(?:$|;)/.test(mime) || path.endsWith('.json')) return 'json';
        if (mime.startsWith('image/') || ['img', 'image'].includes(initiatorType) || /\.(png|jpe?g|gif|webp|avif|svg|ico)$/.test(path)) return 'image';
        if (mime.includes('javascript') || initiatorType === 'script' || /\.m?js$/.test(path)) return 'script';
        if (mime.startsWith('text/css') || path.endsWith('.css')) return 'style';
        if (mime.startsWith('font/') || /\.(woff2?|ttf|otf)$/.test(path)) return 'font';
        if (/^(video|audio)\//.test(mime) || ['audio', 'video'].includes(initiatorType)) return 'media';
        return 'other';
    }

    function snapshot() {
        const navigation = performance.getEntriesByType('navigation')[0];
        const entries = performance.getEntriesByType('resource').filter(entry => /^https?:\/\//i.test(entry.name));
        const resources = entries.map(entry => ({
            url: entry.name, kind: classifyResource(entry), bytes: entry.encodedBodySize || null,
            transferred: entry.transferSize || null, duration: Math.round(entry.duration),
            observedAt: new Date(performance.timeOrigin + entry.responseEnd).toISOString()
        })).sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1)).slice(0, 500);
        return {
            url: location.href, documentUrl: navigation?.name, startedLate, metrics,
            viewport: {width: innerWidth, height: innerHeight}, observedAt: new Date().toISOString(),
            resourceCount: entries.length, resources,
            navigation: navigation && {
                ttfb: Math.round(navigation.responseStart - navigation.startTime),
                dns: Math.round(navigation.domainLookupEnd - navigation.domainLookupStart),
                connection: Math.round(navigation.connectEnd - navigation.connectStart),
                domReady: Math.round(navigation.domContentLoadedEventEnd) || null,
                load: Math.round(navigation.loadEventEnd) || null
            }
        };
    }

    function startMeasurement() {
        if (!started) {
            started = true;
            startedLate = document.readyState !== 'loading';
            observeObservatronVitals((name, value, rating, target) => {
                metrics[name] = {value, rating, target, observedAt: new Date().toISOString()};
                scheduleSnapshot();
            });
            new PerformanceObserver(scheduleSnapshot).observe({type: 'resource', buffered: true});
            window.addEventListener('load', scheduleSnapshot);
            window.addEventListener('pageshow', scheduleSnapshot);
        }
        scheduleSnapshot();
    }

    const initialize = chrome.storage.local.get('observatron').then(({observatron}) => {
        settings ??= {...getDefaultOptions(), ...observatron};
        if (canMeasure()) startMeasurement();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.observatron) return;
        settings = {...getDefaultOptions(), ...changes.observatron.newValue};
        if (canMeasure()) startMeasurement();
    });
    chrome.runtime.onMessage.addListener((request, sender, respond) => {
        if (request.method !== 'measurePagePerformance') return false;
        initialize.then(() => {
            if (!isPageInObservedScope(location.href, settings)) throw new Error('This domain is not monitored by Observatron.');
            manual = true;
            startMeasurement();
            respond(snapshot());
        }).catch(error => respond({error: error.message}));
        return true;
    });
}
