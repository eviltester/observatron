'use strict';

(() => {
    if (globalThis.observatronRegionTools) return;
    let selection;
    let capture;

    function viewport() {
        const visual = window.visualViewport;
        const zoomed = visual && visual.scale !== 1;
        return {
            left: zoomed ? visual.offsetLeft : 0, top: zoomed ? visual.offsetTop : 0,
            width: zoomed ? visual.width : window.innerWidth, height: zoomed ? visual.height : window.innerHeight,
            scale: visual?.scale ?? 1, dpr: window.devicePixelRatio, scrollX: window.scrollX, scrollY: window.scrollY
        };
    }

    function matches(pageUrl, expected) {
        const actual = viewport();
        return !document.hidden && location.href === pageUrl && Object.keys(actual).every(key => actual[key] === expected[key]);
    }

    function elementRegion(selection, visible) {
        const bounds = selection.measure();
        if (!bounds) return null;
        const left = Math.max(bounds.left, visible.left);
        const top = Math.max(bounds.top, visible.top);
        const right = Math.min(bounds.right, visible.left + visible.width);
        const bottom = Math.min(bounds.bottom, visible.top + visible.height);
        return right > left && bottom > top
            ? {left: left - visible.left, top: top - visible.top, width: right - left, height: bottom - top} : null;
    }

    function elementSelection(id, pageUrl) {
        const selection = globalThis.observatronElementRecording;
        if (selection?.id !== id || document.hidden || location.href !== pageUrl) return null;
        const visible = viewport();
        const rect = elementRegion(selection, visible);
        return rect && {rect, viewport: visible};
    }

    function select(pageUrl, id) {
        if (capture || document.hidden || location.href !== pageUrl) return null;
        selection?.cancel();
        const visible = viewport();
        const host = document.createElement('observatron-region-selector');
        const root = host.attachShadow({mode: 'closed'});
        const style = new CSSStyleSheet();
        style.replaceSync(`
            dialog { position: fixed; inset: auto; margin: 0; border: 0; padding: 0; max-width: none; max-height: none;
                box-sizing: border-box; overflow: hidden; background: transparent; cursor: crosshair;
                overscroll-behavior: contain; outline: 0; touch-action: none; user-select: none; color: white; }
            dialog::backdrop { overflow: hidden; overscroll-behavior: contain; background: transparent; }
            dialog:has(.region[hidden]) { background: #0004; }
            dialog:has(.crosshair:not([hidden])) { cursor: none; }
            .region { position: absolute; outline: 2px solid white; box-shadow: 0 0 0 200vmax #0007;
                pointer-events: none; }
            .crosshair { position: absolute; z-index: 1; pointer-events: none; forced-color-adjust: none; }
            .crosshair::before, .crosshair::after {
                content: ''; position: absolute; top: 0; left: 0; box-sizing: border-box; transform: translate(-50%, -50%);
                background: #fff; border: 2px solid #111;
            }
            .crosshair::before { width: 7px; height: 41px; }
            .crosshair::after { width: 41px; height: 7px; }
            @media (prefers-reduced-motion: no-preference) {
                .crosshair::before, .crosshair::after { animation: crosshair-colour 3s linear infinite; }
                @keyframes crosshair-colour {
                    0%, 100% { background-color: #fff; }
                    33% { background-color: #ffe259; }
                    67% { background-color: #75f3ff; }
                }
            }
            .instructions { position: absolute; top: 12px; left: 50%; transform: translateX(-50%);
                padding: 6px 10px; border-radius: 4px; background: #172033; white-space: nowrap;
                font: 14px/1.4 system-ui, sans-serif; pointer-events: none; }
        `);
        root.adoptedStyleSheets = [style];
        const overlay = document.createElement('dialog');
        overlay.setAttribute('aria-label', 'Capture a screenshot region');
        Object.assign(overlay.style, {left: `${visible.left}px`, top: `${visible.top}px`,
            width: `${visible.width}px`, height: `${visible.height}px`});
        const region = document.createElement('div');
        region.className = 'region';
        region.hidden = true;
        const instructions = document.createElement('div');
        instructions.className = 'instructions';
        instructions.textContent = 'Drag to select a region. Press Esc to cancel.';
        const crosshair = document.createElement('span');
        crosshair.className = 'crosshair';
        crosshair.hidden = true;
        crosshair.setAttribute('aria-hidden', 'true');
        overlay.append(region, instructions, crosshair);
        root.append(overlay);

        return new Promise(resolve => {
            const events = new AbortController();
            const {signal} = events;
            const port = chrome.runtime.connect({name: `observatron-region:${id}`});
            let start;
            let done = false;
            function finish(result = null) {
                if (done) return;
                done = true;
                events.abort();
                overlay.close();
                host.remove();
                if (globalThis.observatronRegionSelectorHost === host) delete globalThis.observatronRegionSelectorHost;
                port.disconnect();
                if (selection?.id === id) selection = undefined;
                resolve(result);
            }
            selection = {id, cancel: finish};
            port.onDisconnect.addListener(() => {
                void chrome.runtime.lastError;
                finish();
            });
            const cancel = () => finish();
            const cancelOnChange = () => { if (!matches(pageUrl, visible)) cancel(); };
            function pointerPosition(event) {
                const bounds = overlay.getBoundingClientRect();
                return {
                    x: Math.max(0, Math.min(visible.width, event.clientX - bounds.left)),
                    y: Math.max(0, Math.min(visible.height, event.clientY - bounds.top))
                };
            }
            function rectangle(end) {
                return {left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
                    width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y)};
            }
            function showCrosshair({x, y}) {
                crosshair.hidden = false;
                Object.assign(crosshair.style, {left: `${x}px`, top: `${y}px`});
            }
            overlay.addEventListener('pointerenter', event => {
                if (event.isPrimary) showCrosshair(pointerPosition(event));
            }, {signal});
            overlay.addEventListener('pointerleave', () => { crosshair.hidden = true; }, {signal});
            overlay.addEventListener('pointerdown', event => {
                if (!event.isPrimary || event.button !== 0 || start) return;
                event.preventDefault();
                start = {...pointerPosition(event), id: event.pointerId};
                showCrosshair(start);
                overlay.setPointerCapture(event.pointerId);
            }, {signal});
            overlay.addEventListener('pointermove', event => {
                if (!event.isPrimary) return;
                const point = pointerPosition(event);
                showCrosshair(point);
                if (event.pointerId !== start?.id) return;
                const {left, top, width, height} = rectangle(point);
                region.hidden = false;
                Object.assign(region.style, {left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`});
            }, {signal});
            overlay.addEventListener('pointerup', event => {
                if (event.pointerId !== start?.id) return;
                event.preventDefault();
                const rect = rectangle(pointerPosition(event));
                start = undefined;
                if (rect.width < 1 || rect.height < 1) {
                    region.hidden = true;
                    return;
                }
                // Keep the overlay in place until the pointer's click has been dispatched.
                setTimeout(() => finish(matches(pageUrl, visible) ? {rect, viewport: visible} : null), 0);
            }, {signal});
            overlay.addEventListener('pointercancel', cancel, {signal});
            overlay.addEventListener('contextmenu', event => event.preventDefault(), {signal});
            overlay.addEventListener('cancel', event => {
                event.preventDefault();
                cancel();
            }, {signal});
            window.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    cancel();
                }
            }, {capture: true, signal});
            document.addEventListener('visibilitychange', cancelOnChange, {signal});
            window.addEventListener('pagehide', cancel, {signal});
            window.addEventListener('resize', cancelOnChange, {signal});
            window.addEventListener('scroll', cancelOnChange, {passive: true, signal});
            window.visualViewport?.addEventListener('resize', cancelOnChange, {signal});
            window.visualViewport?.addEventListener('scroll', cancelOnChange, {passive: true, signal});
            document.documentElement.append(host);
            globalThis.observatronRegionSelectorHost = host;
            try {
                overlay.showModal();
            } catch {
                cancel();
            }
        });
    }

    function restore(id) {
        if (capture?.id !== id) return;
        capture.restore();
        capture = undefined;
    }

    function waitForPaint() {
        return new Promise(resolve => {
            const timer = setTimeout(resolve, 250);
            requestAnimationFrame(() => requestAnimationFrame(() => {
                clearTimeout(timer);
                resolve();
            }));
        });
    }

    async function prepare(id, pageUrl, expected) {
        if (capture || selection || !matches(pageUrl, expected)) return false;
        const hud = globalThis.observatronHudHost;
        const visibility = hud?.style.getPropertyValue('visibility');
        const priority = hud?.style.getPropertyPriority('visibility');
        hud?.style.setProperty('visibility', 'hidden', 'important');
        const fallback = setTimeout(() => restore(id), 5000);
        capture = {id, restore: () => {
            clearTimeout(fallback);
            if (visibility) hud?.style.setProperty('visibility', visibility, priority);
            else hud?.style.removeProperty('visibility');
        }};
        await waitForPaint();
        return capture?.id === id && matches(pageUrl, expected);
    }

    function recordingGuide(rect, visible, onStop) {
        const host = document.createElement('observatron-region-recording');
        const root = host.attachShadow({mode: 'closed'});
        const style = new CSSStyleSheet();
        style.replaceSync(`
            .layer { position: fixed; inset: auto; margin: 0; border: 0; padding: 0; overflow: hidden;
                max-width: none; max-height: none; background: transparent; pointer-events: none; z-index: 2147483647;
                direction: ltr; writing-mode: horizontal-tb; }
            .layer::backdrop { background: transparent; pointer-events: none; }
            .outline { position: absolute; outline: 3px solid #ed3030; border-radius: 2px;
                box-shadow: 0 0 0 4px #151515; forced-color-adjust: none; }
            @media (prefers-reduced-motion: no-preference) {
                .outline { animation: recording-outline 2s steps(1, end) infinite; }
                @keyframes recording-outline { 50% { outline-color: #39e85e; } }
            }
            button { position: absolute; visibility: hidden; pointer-events: auto; white-space: nowrap;
                font: 600 13px/1.4 system-ui, sans-serif; color: white; background: #141b27;
                border: 1px solid white; border-radius: 4px; padding: 4px 10px; cursor: pointer; }
            button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
        `);
        root.adoptedStyleSheets = [style];
        const layer = document.createElement('div');
        layer.className = 'layer';
        layer.setAttribute('popover', 'manual');
        Object.assign(layer.style, {left: `${visible.left}px`, top: `${visible.top}px`,
            width: `${visible.width}px`, height: `${visible.height}px`});
        const outline = document.createElement('div');
        outline.className = 'outline';
        outline.setAttribute('aria-hidden', 'true');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Stop';
        button.setAttribute('aria-label', 'Stop and save recording');
        button.addEventListener('click', event => {
            event.stopPropagation();
            button.disabled = true;
            onStop();
        }, {once: true});
        layer.append(outline, button);
        root.append(layer);
        globalThis.observatronRegionRecordingHost = host;
        document.documentElement.append(host);
        try {
            layer.showPopover();
        } catch {
            layer.removeAttribute('popover');
        }

        const {width, height} = button.getBoundingClientRect();
        function update(bounds) {
            // Keep the guide and its shadows outside the crop.
            const edgeGap = 5;
            Object.assign(outline.style, {left: `${bounds.left - edgeGap}px`, top: `${bounds.top - edgeGap}px`,
                width: `${bounds.width + 2 * edgeGap}px`, height: `${bounds.height + 2 * edgeGap}px`});
            const left = Math.max(0, Math.min(bounds.left + (bounds.width - width) / 2, visible.width - width));
            const top = Math.max(0, Math.min(bounds.top + (bounds.height - height) / 2, visible.height - height));
            const gap = 14;
            const position = [
                {left, top: bounds.top + bounds.height + gap},
                {left, top: bounds.top - height - gap},
                {left: bounds.left + bounds.width + gap, top},
                {left: bounds.left - width - gap, top}
            ].find(({left: x, top: y}) => x >= 0 && y >= 0 && x + width <= visible.width && y + height <= visible.height);
            button.style.visibility = position ? 'visible' : 'hidden';
            if (position) Object.assign(button.style, {left: `${position.left}px`, top: `${position.top}px`});
        }
        update(rect);
        return {host, update};
    }

    async function prepareRecording(id, pageUrl, expected, followElement) {
        if (capture || selection || !matches(pageUrl, expected)) return false;
        const element = followElement ? globalThis.observatronElementRecording : undefined;
        if (followElement && (element?.id !== id || !elementRegion(element, expected))) return false;
        if (element) delete globalThis.observatronElementRecording;
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('observatron-hud { visibility: hidden !important; }');
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        const port = chrome.runtime.connect({name: `observatron-region-recording:${id}`});
        const events = new AbortController();
        const {signal} = events;
        let guide;
        let tracking;
        capture = {
            id,
            showRegion: rect => {
                if (guide) return;
                guide = recordingGuide(rect, expected, () => port.postMessage({action: 'stop'}));
                if (!element) return;
                function track() {
                    const next = elementRegion(element, expected);
                    if (!next) {
                        port.postMessage({action: 'stop', reason: 'The element is no longer visible.'});
                        return;
                    }
                    if (Object.keys(next).some(key => next[key] !== rect[key])) {
                        rect = next;
                        guide.update(rect);
                        port.postMessage({action: 'bounds', rect});
                    }
                    tracking = requestAnimationFrame(track);
                }
                track();
            },
            restore: () => {
                events.abort();
                if (tracking !== undefined) cancelAnimationFrame(tracking);
                guide?.host.remove();
                if (globalThis.observatronRegionRecordingHost === guide?.host) delete globalThis.observatronRegionRecordingHost;
                document.adoptedStyleSheets = document.adoptedStyleSheets.filter(style => style !== sheet);
                port.disconnect();
            }
        };
        const stop = () => restore(id);
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            stop();
        });
        const stopOnViewportChange = () => {
            const current = viewport();
            if (['width', 'height', 'left', 'top', 'dpr', 'scale'].some(key => current[key] !== expected[key])) stop();
        };
        window.addEventListener('resize', stopOnViewportChange, {signal});
        window.visualViewport?.addEventListener('resize', stopOnViewportChange, {signal});
        window.visualViewport?.addEventListener('scroll', stopOnViewportChange, {passive: true, signal});
        window.addEventListener('pagehide', stop, {signal});
        await waitForPaint();
        if (capture?.id !== id || !matches(pageUrl, expected)) {
            stop();
            return false;
        }
        return true;
    }

    globalThis.observatronRegionTools = {select, prepare, prepareRecording, elementSelection, restore,
        showRecording: (id, rect) => { if (capture?.id === id) capture.showRegion?.(rect); },
        verify: (id, pageUrl, expected) => capture?.id === id && !selection && matches(pageUrl, expected)};
})();
