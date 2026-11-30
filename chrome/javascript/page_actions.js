'use strict';

const recordPageAction = (() => {
    const pending = new Map();
    let flushTimer;
    let enabled = true;
    let settingsChanged = false;

    function applySettings(settings) {
        enabled = settings?.actionsHistoryLimit !== 0;
        if (!enabled) {
            pending.clear();
            clearTimeout(flushTimer);
            flushTimer = undefined;
        }
    }

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.observatron) return;
        settingsChanged = true;
        applySettings(changes.observatron.newValue);
    });
    chrome.storage.local.get('observatron').then(({observatron}) => {
        if (!settingsChanged) applySettings(observatron);
    }).catch(() => {});

    function flush(immediate) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
        const actions = [...pending.values()].flatMap(byElement => [...byElement.values()]);
        pending.clear();
        if (immediate) actions.push(immediate);
        if (!actions.length) return;

        const entries = actions.map(({element, ...action}) => {
            const selectors = [];
            for (let node = element; node?.isConnected; node = node.getRootNode().host) {
                selectors.unshift(elementCssSelector(node));
            }
            return {...action, selectors};
        });
        void chrome.runtime.sendMessage({method: 'recordPageActions', entries}).catch(() => {});
    }

    function record(kind, event, element, position = {}) {
        if (!enabled || !event.isTrusted || (kind === 'resize' && globalThis.observatronEmulatingViewport)) return;
        if (element && [globalThis.observatronHudHost, globalThis.observatronRegionSelectorHost,
            globalThis.observatronRegionRecordingHost].includes(element)) return;
        const action = {kind, url: location.href, time: performance.timeOrigin + event.timeStamp, element, ...position};
        if (kind === 'click' || kind === 'double-click') {
            flush(action);
            return;
        }
        if (!pending.has(kind)) pending.set(kind, new Map());
        pending.get(kind).set(element, action);
        if (flushTimer === undefined) flushTimer = setTimeout(flush, 200);
    }

    const eventElement = event => event.composedPath().find(node => node.nodeType === 1);
    window.addEventListener('dblclick', event => record('double-click', event, eventElement(event)), true);
    window.addEventListener('input', event => record('input', event, eventElement(event)), true);
    window.addEventListener('scroll', event => {
        const element = event.target === document ? document.scrollingElement : eventElement(event);
        record('scroll', event, element, {x: Math.round(element?.scrollLeft ?? window.scrollX),
            y: Math.round(element?.scrollTop ?? window.scrollY)});
    }, {capture: true, passive: true});
    window.addEventListener('resize', event => record('resize', event, undefined,
        {width: window.innerWidth, height: window.innerHeight}), {passive: true});
    window.addEventListener('pagehide', () => flush());
    return record;
})();
