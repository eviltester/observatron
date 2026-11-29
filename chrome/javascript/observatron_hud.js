'use strict';

(() => {
    if (globalThis.observatronHudInstalled) return;
    globalThis.observatronHudInstalled = true;

    const labels = {
        axe: 'Axe issues', comments: 'HTML comments', links: 'Broken links', images: 'Broken images',
        traffic: 'Traffic matches', networkErrors: 'Network errors', console: 'Console entries', autoNotes: 'AutoNotes saved'
    };
    const values = new Map();
    let visible = false;
    let status;
    let feedback;
    let position;
    let dragging = false;
    let savingPosition;
    let refreshTimer;
    let revision = 0;

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.observatronEngagedDomain || changes.observatron_notes) scheduleRefresh();
    });
    chrome.runtime.onMessage.addListener(message => {
        if (['observatronHudVisibilityChanged', 'observatronStatusChanged'].includes(message.method)) scheduleRefresh(true);
        else if (message.method === 'observatronHudChanged') scheduleRefresh();
    });
    document.addEventListener('visibilitychange', () => scheduleRefresh(true));
    window.addEventListener('pageshow', () => scheduleRefresh(true));
    window.addEventListener('resize', () => {
        const host = globalThis.observatronHudHost;
        if (host && position) place(host, position.left, position.top);
    });
    scheduleRefresh(true);

    function unmount() {
        visible = false;
        ++revision;
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
        globalThis.observatronHudHost?.remove();
        delete globalThis.observatronHudHost;
        values.clear();
    }

    function scheduleRefresh(force = false) {
        if ((!visible && !force) || document.hidden || refreshTimer !== undefined) return;
        const current = ++revision;
        refreshTimer = setTimeout(async () => {
            refreshTimer = undefined;
            const state = await chrome.runtime.sendMessage({method: 'getObservatronHud'}).catch(() => undefined);
            if (current !== revision) return;
            if (state?.visible && state.snapshot) {
                visible = true;
                render(state);
            } else if (state?.visible === false) {
                unmount();
            }
        }, 40);
    }

    function render({snapshot, allowed, position: savedPosition, colors}) {
        if (savedPosition && !dragging && !savingPosition) position = savedPosition;
        if (!globalThis.observatronHudHost?.isConnected) mount();
        status.textContent = !allowed ? 'Outside scope' : snapshot.observing ? 'On' : 'Off';
        status.dataset.observing = allowed && snapshot.observing ? 'on' : 'off';
        for (const [key, {button, count, manual, manualCount, activity}] of values) {
            const state = snapshot[key];
            button.disabled = !allowed;
            count.textContent = key === 'autoNotes' ? state : state.count;
            count.style.color = colors[key];
            activity.hidden = !allowed || !state.running;
            if (manual) {
                manual.hidden = !state.needsReview;
                manualCount.textContent = state.needsReview;
                manualCount.style.color = colors.axeManual;
            }
        }
        if (position) place(globalThis.observatronHudHost, position.left, position.top);
    }

    async function hudAction(method, details) {
        try {
            feedback.hidden = true;
            const response = await chrome.runtime.sendMessage({method, ...details});
            if (!response?.success) throw new Error(response?.error || 'Observatron did not confirm the action.');
            return true;
        } catch (error) {
            feedback.textContent = error.message;
            feedback.hidden = false;
            return false;
        }
    }

    function place(host, left, top) {
        const {width, height} = host.getBoundingClientRect();
        const clamped = {
            left: Math.max(0, Math.min(left, window.innerWidth - width)),
            top: Math.max(0, Math.min(top, window.innerHeight - height))
        };
        Object.assign(host.style, {left: `${clamped.left}px`, top: `${clamped.top}px`, right: 'auto', bottom: 'auto'});
        return clamped;
    }

    function persistPosition() {
        const pending = hudAction('saveObservatronHudPosition', {position});
        savingPosition = pending;
        void pending.finally(() => {
            if (savingPosition === pending) savingPosition = undefined;
        });
    }

    function bindDrag(handle, host, list) {
        let drag;
        let moved = false;
        handle.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;
            const {left, top} = host.getBoundingClientRect();
            drag = {id: event.pointerId, left, top, x: event.clientX, y: event.clientY};
            dragging = true;
            moved = false;
            handle.setPointerCapture(event.pointerId);
        });
        handle.addEventListener('pointermove', event => {
            if (event.pointerId !== drag?.id) return;
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (!moved && Math.hypot(dx, dy) < 4) return;
            moved = true;
            position = place(host, drag.left + dx, drag.top + dy);
        });
        function finishDrag(event) {
            if (event.pointerId !== drag?.id) return;
            drag = undefined;
            dragging = false;
            if (moved) persistPosition();
        }
        handle.addEventListener('pointerup', finishDrag);
        handle.addEventListener('pointercancel', finishDrag);
        handle.addEventListener('lostpointercapture', finishDrag);
        handle.addEventListener('click', event => {
            if (moved && event.detail) return;
            list.hidden = !list.hidden;
            handle.setAttribute('aria-expanded', String(!list.hidden));
            if (position) place(host, position.left, position.top);
        });
        const directions = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};
        handle.addEventListener('keydown', event => {
            const direction = directions[event.key];
            if (!direction) return;
            event.preventDefault();
            const {left, top} = host.getBoundingClientRect();
            position = place(host, left + 16 * direction[0], top + 16 * direction[1]);
            persistPosition();
        });
    }

    function mount() {
        const host = document.createElement('observatron-hud');
        const root = host.attachShadow({mode: 'closed'});
        const style = new CSSStyleSheet();
        style.replaceSync(`
            :host { all: initial; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; }
            aside {
                background: #fff; color: #1f2937; font: 13px/1.4 system-ui, sans-serif;
                border: 1px solid #8994a3; border-radius: 8px; box-shadow: 0 2px 10px #0003;
                max-width: calc(100vw - 24px); max-height: calc(100vh - 24px); overflow: auto;
            }
            aside:has(ul:not([hidden])) { width: min(242px, calc(100vw - 26px)); }
            header { display: flex; align-items: center; }
            button { font: inherit; color: inherit; border: 0; background: transparent; cursor: pointer; }
            button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: -3px; border-radius: 4px; }
            .handle { flex: 1; padding: 7px 8px; cursor: grab; touch-action: none; user-select: none; text-align: start; }
            .handle:active { cursor: grabbing; }
            .grip { margin-inline-end: 5px; color: #455569; }
            .close { padding: 3px 8px; margin: 2px 3px; font-size: 18px; line-height: 1.4; }
            [data-observing] { font-weight: 650; }
            [data-observing="on"] { color: #116034; }
            [data-observing="off"] { color: #9f2722; }
            ul { margin: 0; padding: 4px 5px; list-style: none; border-top: 1px solid #d9e0e9; }
            li button { display: flex; width: 100%; justify-content: space-between; gap: 8px; padding: 3px 5px; text-align: start; }
            li button:enabled:hover, .close:hover { background: #edf2f7; }
            li button:disabled { cursor: default; }
            .count { text-align: end; font-variant-numeric: tabular-nums; }
            .number { font-weight: 650; }
            .feedback { color: #9f2722; margin: 0; padding: 4px 10px 8px; }
        `);
        root.adoptedStyleSheets = [style];
        const aside = document.createElement('aside');
        aside.setAttribute('aria-label', 'Observatron heads-up display');
        const header = document.createElement('header');
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'handle';
        handle.title = 'Drag or use arrow keys to move. Click to collapse or expand.';
        handle.setAttribute('aria-expanded', 'true');
        handle.setAttribute('aria-controls', 'hud-results');
        const grip = document.createElement('span');
        grip.className = 'grip';
        grip.setAttribute('aria-hidden', 'true');
        grip.textContent = '⠿';
        const title = document.createElement('strong');
        title.textContent = 'Observatron';
        status = document.createElement('span');
        status.title = 'Observation status for this page';
        handle.append(grip, title, ' · ', status);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'close';
        close.textContent = '×';
        close.setAttribute('aria-label', 'Close Observatron HUD');
        close.addEventListener('click', async () => {
            if (await hudAction('closeObservatronHud')) unmount();
        });
        header.append(handle, close);
        const list = document.createElement('ul');
        list.id = 'hud-results';
        for (const [key, label] of Object.entries(labels)) {
            const row = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.title = `Open ${label} in the side panel`;
            button.addEventListener('click', () => hudAction('openObservatronHudDestination', {destination: key}));
            const term = document.createElement('span');
            term.textContent = label;
            const stats = document.createElement('span');
            stats.className = 'count';
            const count = document.createElement('span');
            count.className = 'number';
            stats.append(count);
            let manual, manualCount;
            if (key === 'axe') {
                manual = document.createElement('span');
                manualCount = document.createElement('span');
                manualCount.className = 'number';
                manual.append(' · ', manualCount, ' manual');
                stats.append(manual);
            }
            const activity = document.createElement('span');
            activity.textContent = ' · Active';
            stats.append(activity);
            values.set(key, {button, count, manual, manualCount, activity});
            button.append(term, stats);
            row.append(button);
            list.append(row);
        }
        feedback = document.createElement('p');
        feedback.className = 'feedback';
        feedback.setAttribute('role', 'status');
        feedback.hidden = true;
        aside.append(header, list, feedback);
        root.append(aside);
        globalThis.observatronHudHost = host;
        document.documentElement.append(host);
        bindDrag(handle, host, list);
    }
})();
