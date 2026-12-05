'use strict';

const recordPageAction = (() => {
    const pending = new Map();
    const dragThreshold = 5;
    let pointerDrag;
    let nativeDrag;
    let flushTimer;
    let enabled = true;
    let settingsChanged = false;
    let historyLimit;
    let syncState;
    let captureInputValues = false;
    let editedFields = new WeakSet();
    const sensitiveFields = new WeakSet();
    const inputValueLimit = 2048;

    function applySettings() {
        enabled = historyLimit !== 0 || syncState === 'recording';
        if (!enabled) {
            pointerDrag = nativeDrag = undefined;
            editedFields = new WeakSet();
            pending.clear();
            clearTimeout(flushTimer);
            flushTimer = undefined;
        }
    }

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !(changes.observatron || changes.observatronSyncRecording)) return;
        settingsChanged = true;
        if (changes.observatron) {
            historyLimit = changes.observatron.newValue?.actionsHistoryLimit;
            captureInputValues = changes.observatron.newValue?.captureActionInputValues === true;
        }
        if (changes.observatronSyncRecording) syncState = changes.observatronSyncRecording.newValue?.state;
        applySettings();
    });
    chrome.storage.local.get(['observatron', 'observatronSyncRecording']).then(({observatron, observatronSyncRecording}) => {
        if (!settingsChanged) {
            historyLimit = observatron?.actionsHistoryLimit;
            captureInputValues = observatron?.captureActionInputValues === true;
            syncState = observatronSyncRecording?.state;
            applySettings();
        }
    }).catch(() => {});

    function actionSelectors(element) {
        const selectors = [];
        for (let node = element; node?.isConnected; node = node.getRootNode().host) {
            selectors.unshift(elementCssSelector(node));
        }
        return selectors;
    }

    function isObservatronElement(element) {
        return element && [globalThis.observatronHudHost, globalThis.observatronRegionSelectorHost,
            globalThis.observatronRegionRecordingHost].includes(element);
    }

    function flush(immediate) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
        const actions = [...pending.values()].flatMap(byElement => [...byElement.values()]);
        pending.clear();
        if (immediate) actions.push(immediate);
        if (!actions.length) return;

        const entries = actions.map(({element, ...action}) => ({...action, selectors: action.selectors ?? actionSelectors(element)}));
        void chrome.runtime.sendMessage({method: 'recordPageActions', entries}).catch(() => {});
    }

    function record(kind, event, element, position = {}) {
        if (!enabled || !event.isTrusted || (kind === 'resize' && globalThis.observatronEmulatingViewport)) return;
        if (isObservatronElement(element)) return;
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
    const point = event => ({x: event.clientX, y: event.clientY});
    const exceedsThreshold = (start, event) => Math.hypot(event.clientX - start.x, event.clientY - start.y) >= dragThreshold;
    const passiveCapture = {capture: true, passive: true};

    function inputField(element) {
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(element?.tagName)) return element;
        if (!element?.isContentEditable) return;
        while (element.parentElement?.isContentEditable) element = element.parentElement;
        return element;
    }

    function isSensitiveField(field) {
        const hints = ['id', 'name', 'aria-label', 'autocomplete'].map(name => field.getAttribute(name)).join(' ');
        return sensitiveFields.has(field) || ['password', 'file', 'hidden'].includes(field.type) ||
            /pass(?:word|wd|phrase|code)|one[-_ ]?time|(?:^|[^a-z])(?:pwd|otp|pin|cvv|cvc|cc-)|credit[-_ ]?card|card[-_ ]?number|security[-_ ]?code|token|secret|api[-_ ]?key/i.test(hints);
    }

    function inputChange(field) {
        if (isSensitiveField(field)) return {state: 'omitted'};
        if (!captureInputValues) return {state: 'disabled'};
        if (['checkbox', 'radio'].includes(field.type)) return {state: 'retained', value: field.checked};
        const value = field.multiple && field.tagName === 'SELECT'
            ? [...field.selectedOptions].map(option => option.value).join('\n')
            : field.value ?? field.textContent;
        return {state: 'retained', value: value.slice(0, inputValueLimit), truncated: value.length > inputValueLimit};
    }

    function dragSource(event) {
        const element = eventElement(event);
        if (!enabled || !event.isTrusted || !element || isObservatronElement(element)) return;
        return {url: location.href, start: point(event), selectors: actionSelectors(element)};
    }

    function releaseTarget(event) {
        // A site's pointer capture can make pointerup target the source even when released elsewhere.
        let target = document.elementFromPoint(event.clientX, event.clientY);
        while (target?.shadowRoot) {
            const inner = target.shadowRoot.elementFromPoint?.(event.clientX, event.clientY);
            if (!inner || inner === target) break;
            target = inner;
        }
        return target;
    }

    function recordDrag({start, selectors, url}, event, target, cancelled = false) {
        const drag = {start, end: point(event)};
        if (cancelled) drag.cancelled = true;
        if (!isObservatronElement(target)) drag.targetSelectors = actionSelectors(target);
        flush({kind: 'drag', url, time: performance.timeOrigin + event.timeStamp, selectors, drag});
    }

    window.addEventListener('pointerdown', event => {
        if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
        const source = dragSource(event);
        nativeDrag = undefined;
        pointerDrag = source && {...source, pointerId: event.pointerId, moved: false};
    }, passiveCapture);
    window.addEventListener('pointermove', event => {
        if (!event.isTrusted || pointerDrag?.pointerId !== event.pointerId) return;
        if (!(event.buttons & 1)) pointerDrag = undefined;
        else if (!pointerDrag.moved) pointerDrag.moved = exceedsThreshold(pointerDrag.start, event);
    }, passiveCapture);
    window.addEventListener('pointerup', event => {
        if (!event.isTrusted || event.button !== 0 || pointerDrag?.pointerId !== event.pointerId) return;
        const source = pointerDrag;
        pointerDrag = undefined;
        if (source.moved || exceedsThreshold(source.start, event)) recordDrag(source, event, releaseTarget(event));
    }, passiveCapture);
    window.addEventListener('pointercancel', event => {
        if (event.isTrusted && pointerDrag?.pointerId === event.pointerId) pointerDrag = undefined;
    }, passiveCapture);
    window.addEventListener('blur', () => { pointerDrag = undefined; });

    // Chrome cancels the pointer stream when an HTML drag starts. Record its drop events separately.
    window.addEventListener('dragstart', event => {
        const source = dragSource(event);
        if (!source) return;
        nativeDrag = {...source, start: pointerDrag?.start ?? source.start};
        const started = nativeDrag;
        setTimeout(() => {
            if (nativeDrag === started && event.defaultPrevented) nativeDrag = undefined;
        }, 0);
    }, passiveCapture);
    window.addEventListener('drop', event => {
        if (!event.isTrusted || !nativeDrag) return;
        const source = nativeDrag;
        pointerDrag = nativeDrag = undefined;
        recordDrag(source, event, eventElement(event));
    }, passiveCapture);
    window.addEventListener('dragend', event => {
        if (!event.isTrusted || !nativeDrag) return;
        const source = nativeDrag;
        pointerDrag = nativeDrag = undefined;
        recordDrag(source, event, undefined, event.dataTransfer?.dropEffect === 'none');
    }, passiveCapture);

    window.addEventListener('dblclick', event => record('double-click', event, eventElement(event)), true);
    window.addEventListener('input', event => {
        const element = eventElement(event);
        const field = inputField(element);
        if (enabled && event.isTrusted && field) {
            editedFields.add(field);
            if (isSensitiveField(field)) sensitiveFields.add(field);
        }
        record('input', event, field || element);
    }, true);
    window.addEventListener('change', event => {
        const field = inputField(eventElement(event));
        if (!enabled || !event.isTrusted || !field) return;
        editedFields.delete(field);
        record('input-change', event, field, {input: inputChange(field)});
    }, true);
    window.addEventListener('focusout', event => {
        const field = inputField(eventElement(event));
        if (!enabled || !event.isTrusted || !field || field.contains(event.relatedTarget) || !editedFields.delete(field)) return;
        record('input-change', event, field, {input: inputChange(field)});
    }, true);
    window.addEventListener('scroll', event => {
        const element = event.target === document ? document.scrollingElement : eventElement(event);
        record('scroll', event, element, {x: Math.round(element?.scrollLeft ?? window.scrollX),
            y: Math.round(element?.scrollTop ?? window.scrollY)});
    }, {capture: true, passive: true});
    window.addEventListener('resize', event => record('resize', event, undefined,
        {width: window.innerWidth, height: window.innerHeight}), {passive: true});
    window.addEventListener('pagehide', () => {
        pointerDrag = nativeDrag = undefined;
        flush();
    });
    return record;
})();
