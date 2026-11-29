'use strict';

const monitorNoteDialog = document.getElementById('monitor-note-dialog');

const showPanelView = (() => {
    const tabs = [...document.querySelectorAll('#sidepanel-tabs [role="tab"]')];
    const targetPage = document.getElementById('target-page');
    // Move the existing controls so the focused views share their state and handlers.
    const sharedControls = [...document.querySelectorAll('[data-focused-panel]')].map(control => {
        const home = document.createComment('Shared control position');
        control.before(home);
        return {control, home, panelId: control.dataset.focusedPanel};
    });
    let leavingOptions = false;

    async function selectPanelTab(selected) {
        const current = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
        if (current === selected) return true;
        if (leavingOptions || monitorNoteDialog.open) return false;
        if (current.id === 'options-tab' && typeof saveOptionsOnLeave === 'function') {
            leavingOptions = true;
            try {
                if (!await saveOptionsOnLeave()) {
                    current.focus();
                    window.scrollTo(0, 0);
                    return false;
                }
            } finally {
                leavingOptions = false;
            }
        }
        const panel = document.getElementById(selected.getAttribute('aria-controls'));
        for (const {control, home, panelId} of sharedControls) {
            if (panelId === panel.id) panel.append(control);
            else if (control.previousSibling !== home) home.after(control);
        }
        if (panel.id === 'observatron-panel' && !noteEditor.hidden) {
            document.getElementById('observatron-notes').open = true;
        }
        for (const tab of tabs) {
            const active = tab === selected;
            tab.setAttribute('aria-selected', String(active));
            tab.tabIndex = active ? 0 : -1;
            document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
        }
        targetPage.hidden = panel.id === 'options-container';
        window.scrollTo(0, 0);
        selected.focus({preventScroll: true});
        return true;
    }

    bindTabNavigation(tabs, selectPanelTab);
    return id => selectPanelTab(document.getElementById(id));
})();

function appendToNoteDraft(text) {
    setNoteEditorOpen(true);
    noteDraft.value = noteDraft.value ? `${noteDraft.value}\n\n${text}` : text;
    updateNoteLocatorScreenshots();
    noteDraft.focus();
    noteDraft.setSelectionRange(noteDraft.value.length, noteDraft.value.length);
}

function focusPanelTop() {
    window.scrollTo(0, 0);
    document.querySelector('#sidepanel-tabs [aria-selected="true"]').focus({preventScroll: true});
}

const panelInspectedTabId = chrome.devtools?.inspectedWindow?.tabId;
const devtoolsPageUrl = chrome.runtime.getURL('devtools/devtools.html');
const elementActionButtons = document.querySelectorAll('button[data-element-source]');
const panelActionsInProgress = new Set();
const clickedElementPorts = new Map();
let clickedElementUpdate = 0;
let elementDevtoolsChannel;
let elementDevtoolsPort;
let targetPageUpdate = 0;
let shownTargetTabId;
let shownTargetWindowId;
let shownPanelTab;
let panelScopeOptions;
const panelTargetObservers = new Set();
const targetPageLink = document.getElementById('target-page-url');
const targetPageCopy = document.getElementById('copy-target-page-url');
const targetPageNote = document.getElementById('create-target-page-note');
const targetPageCopyFeedback = document.getElementById('target-page-copy-feedback');
let targetPageCopyTimer;

function mostRecentClick(clicks) {
    return clicks.reduce((latest, click) => Number.isFinite(click?.time) &&
        (!latest || click.time > latest.time) ? click : latest, null);
}

function updateElementActionButtons() {
    const last = mostRecentClick(Array.from(clickedElementPorts.values(), entry => entry.click));
    const availability = {
        active: Boolean(last?.available),
        selected: panelInspectedTabId !== undefined || Boolean(elementDevtoolsPort)
    };
    for (const button of elementActionButtons) {
        button.disabled = panelActionsInProgress.has(button) || !availability[button.dataset.elementSource];
    }
}

async function activePageFrames(tabId) {
    const frames = await chrome.webNavigation.getAllFrames({tabId});
    return (frames || []).filter(frame => frame.documentId &&
        (!frame.documentLifecycle || frame.documentLifecycle === 'active'));
}

async function syncClickedElementPorts(tabId, refresh = false) {
    const update = ++clickedElementUpdate;
    if (refresh) {
        for (const {port} of clickedElementPorts.values()) {
            try {
                port.postMessage('refresh');
            } catch {
                // Navigation can close a document's port before onDisconnect runs.
            }
        }
    }
    const frames = await activePageFrames(tabId).catch(() => []);
    if (update !== clickedElementUpdate || tabId !== shownTargetTabId) return;

    const documents = new Set(frames.map(frame => frame.documentId));
    for (const [documentId, entry] of clickedElementPorts) {
        if (!documents.has(documentId)) {
            clickedElementPorts.delete(documentId);
            entry.port.disconnect();
        }
    }
    for (const documentId of documents) {
        if (clickedElementPorts.has(documentId)) continue;
        const port = chrome.tabs.connect(tabId, {name: 'observatron-element-click', documentId});
        const entry = {port, click: null};
        clickedElementPorts.set(documentId, entry);
        port.onMessage.addListener(click => {
            if (clickedElementPorts.get(documentId) !== entry) return;
            entry.click = click;
            updateElementActionButtons();
        });
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (clickedElementPorts.get(documentId) !== entry) return;
            clickedElementPorts.delete(documentId);
            updateElementActionButtons();
        });
    }
    updateElementActionButtons();
}

function requestElementDevtoolsStatus() {
    void chrome.runtime.sendMessage({
        type: 'observatronTrackElementDevtools', tabId: shownTargetTabId, channel: elementDevtoolsChannel
    }).catch(() => {});
}

if (panelInspectedTabId === undefined) {
    chrome.runtime.onConnect.addListener(port => {
        if (port.name !== elementDevtoolsChannel || port.sender?.url !== devtoolsPageUrl) return;
        if (elementDevtoolsPort) {
            port.disconnect();
            return;
        }
        elementDevtoolsPort = port;
        updateElementActionButtons();
        port.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (elementDevtoolsPort !== port) return;
            elementDevtoolsPort = undefined;
            updateElementActionButtons();
        });
    });
    chrome.runtime.onMessage.addListener((request, sender) => {
        if (request.type === 'observatronFocusSidePanel' && sender.url === chrome.runtime.getURL('javascript/worker.js') &&
            request.tabId === shownTargetTabId) {
            focusPanelTop();
        }
        if (request.type === 'observatronElementDevtoolsReady' && sender.url === devtoolsPageUrl &&
            request.tabId === shownTargetTabId && elementDevtoolsChannel) {
            requestElementDevtoolsStatus();
        }
    });
}

function setElementActionTarget(tabId) {
    if (shownTargetTabId === tabId) return;
    shownTargetTabId = tabId;
    ++clickedElementUpdate;
    const oldPorts = [...clickedElementPorts.values()];
    clickedElementPorts.clear();
    for (const {port} of oldPorts) port.disconnect();
    const oldDevtoolsPort = elementDevtoolsPort;
    elementDevtoolsPort = undefined;
    elementDevtoolsChannel = undefined;
    oldDevtoolsPort?.disconnect();
    updateElementActionButtons();
    if (panelInspectedTabId === undefined && tabId !== undefined) {
        elementDevtoolsChannel = `observatron-element-devtools:${crypto.randomUUID()}`;
        requestElementDevtoolsStatus();
    }
}

async function getPanelTab() {
    if (panelInspectedTabId !== undefined) return chrome.tabs.get(panelInspectedTabId);
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    return tab;
}

async function refreshPanelTarget() {
    const update = ++targetPageUpdate;
    const tab = await getPanelTab().catch(() => undefined);
    if (update !== targetPageUpdate) return;
    shownTargetWindowId = tab?.windowId;
    setElementActionTarget(tab?.id);
    const targetChanged = tab?.id !== shownPanelTab?.id || tab?.url !== shownPanelTab?.url || tab?.pendingUrl !== shownPanelTab?.pendingUrl;
    shownPanelTab = tab;
    renderTargetPageUrl(tab?.url);
    if (targetChanged) for (const observer of panelTargetObservers) observer(tab);
    if (tab) void syncClickedElementPorts(tab.id, true);
}

let panelTextZoomRevision = 0;

async function refreshPanelTextZoom() {
    const revision = ++panelTextZoomRevision;
    const root = document.documentElement;
    if (root.dataset.sidepanelTextSize !== 'tab-zoom') {
        root.style.removeProperty('--sidepanel-tab-zoom');
        return;
    }

    const tabId = shownPanelTab?.id;
    const zoom = tabId === undefined ? 1 : await chrome.tabs.getZoom(tabId).catch(() => 1);
    if (revision === panelTextZoomRevision) root.style.setProperty('--sidepanel-tab-zoom', zoom);
}

panelTargetObservers.add(refreshPanelTextZoom);
chrome.tabs.onZoomChange.addListener(({tabId}) => {
    if (tabId === shownPanelTab?.id) void refreshPanelTextZoom();
});

function renderTargetPageUrl(url) {
    const suffix = url?.search(/[?#]/) ?? -1;
    targetPageLink.textContent = !url ? 'Page URL unavailable' : suffix === -1 ? url : `${url.slice(0, suffix + 1)}…`;
    targetPageLink.title = url || '';
    if (/^https?:\/\//i.test(url || '')) targetPageLink.href = url;
    else targetPageLink.removeAttribute('href');
    targetPageCopy.disabled = !url;
    targetPageNote.disabled = !url;
}

function watchPanelPageReport(reportKey, render, select = (report, tab) => report?.url === tab?.url ? report : undefined) {
    let key;
    let target;
    let revision = 0;

    function applyReport(report) {
        ++revision;
        render(select(report, target));
    }

    function watchTarget(tab) {
        key = tab ? reportKey(tab.id) : undefined;
        target = tab;
        applyReport();
        if (!key) return;
        const expected = revision;
        const requestedKey = key;
        chrome.storage.session.get(requestedKey).then(result => {
            if (expected === revision) applyReport(result[requestedKey]);
        }).catch(() => {});
    }

    panelTargetObservers.add(watchTarget);
    if (shownPanelTab) watchTarget(shownPanelTab);
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'session' && key && changes[key]) applyReport(changes[key].newValue);
    });

    return {
        async save(tab, report) {
            const destination = reportKey(tab.id);
            const expected = revision;
            await chrome.storage.session.set({[destination]: report});
            if (expected === revision && key === destination && target?.url === report.url) applyReport(report);
        },
        async clear() {
            applyReport();
            if (key) await chrome.storage.session.remove(key);
        }
    };
}

document.getElementById('target-page-label').textContent = panelInspectedTabId === undefined ? 'Active Page:' : 'Inspected Page:';
if (panelInspectedTabId === undefined) {
    chrome.tabs.onActivated.addListener(({tabId, windowId}) => {
        if (shownTargetWindowId !== undefined && windowId !== shownTargetWindowId) return;
        if (tabId !== shownTargetTabId) setElementActionTarget(undefined);
        void refreshPanelTarget();
    });
}
chrome.tabs.onUpdated.addListener((tabId, change) => {
    if ((change.url !== undefined || change.status === 'loading' || change.status === 'complete') &&
        tabId === (panelInspectedTabId ?? shownTargetTabId)) void refreshPanelTarget();
});
chrome.tabs.onRemoved.addListener(tabId => {
    if (tabId === shownTargetTabId) void refreshPanelTarget();
});
for (const event of [chrome.webNavigation.onCommitted, chrome.webNavigation.onDOMContentLoaded]) {
    event.addListener(({tabId}) => {
        if (tabId === shownTargetTabId) void syncClickedElementPorts(tabId);
    });
}
for (const event of [chrome.webNavigation.onHistoryStateUpdated, chrome.webNavigation.onReferenceFragmentUpdated]) {
    event.addListener(({tabId}) => {
        if (tabId === shownTargetTabId) void syncClickedElementPorts(tabId, true);
    });
}
void refreshPanelTarget();

const panelActionWarnings = new WeakMap();

function warningForAction(button) {
    const anchor = button.closest('[data-action-group]') || button;
    if (panelActionWarnings.has(anchor)) return panelActionWarnings.get(anchor);

    const template = document.getElementById('panel-action-warning-template');
    const warning = template.content.firstElementChild.cloneNode(true);
    const message = warning.querySelector('[role="alert"]');
    const dismiss = warning.querySelector('button');
    let timeout;
    function clearWarning() {
        clearTimeout(timeout);
        warning.hidden = true;
        message.textContent = '';
    }
    function showWarning(text) {
        clearTimeout(timeout);
        warning.hidden = false;
        message.textContent = text;
        timeout = setTimeout(clearWarning, 15000);
    }
    dismiss.addEventListener('click', clearWarning);
    anchor.after(warning);
    const controls = {clearWarning, showWarning};
    panelActionWarnings.set(anchor, controls);
    return controls;
}

function registerPanelAction(control, action) {
    const button = typeof control === 'string' ? document.getElementById(control) : control;
    const form = button.type === 'submit' ? button.form : null;
    const hasElementSource = Boolean(button.dataset.elementSource);
    const {clearWarning, showWarning} = warningForAction(button);
    (form || button).addEventListener(form ? 'submit' : 'click', async event => {
        if (form) event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        if (hasElementSource) panelActionsInProgress.add(button);
        clearWarning();
        try {
            const warning = await action();
            if (typeof warning === 'string') showWarning(warning);
        } catch (error) {
            showWarning(error.message);
        } finally {
            if (hasElementSource) {
                panelActionsInProgress.delete(button);
                updateElementActionButtons();
            } else {
                button.disabled = false;
            }
        }
    });
}

{
    const notice = document.getElementById('domain-scope-notice');
    const message = document.getElementById('domain-scope-message');
    const add = document.getElementById('add-observed-domain');
    const pageActions = document.querySelectorAll('[data-page-action]');
    const {clearWarning, showWarning} = warningForAction(add);
    let changed = false;
    let saving = false;

    function renderDomainScope() {
        const url = shownPanelTab?.pendingUrl || shownPanelTab?.url;
        const host = observedHostname(url);
        const allowed = panelAllowsPage(shownPanelTab);
        for (const control of pageActions) control.inert = !allowed;
        notice.hidden = !panelScopeOptions || !host || allowed;
        add.disabled = saving || Boolean(shownPanelTab?.pendingUrl && shownPanelTab.pendingUrl !== shownPanelTab.url);
        if (!notice.hidden) message.textContent = `${host} is not monitored by Observatron. Would you like to add it to the observed list?`;
    }

    panelTargetObservers.add(() => {
        clearWarning();
        renderDomainScope();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.observatron) return;
        changed = true;
        panelScopeOptions = changes.observatron.newValue || {};
        renderDomainScope();
    });
    chrome.storage.local.get('observatron').then(({observatron}) => {
        if (!changed) panelScopeOptions = observatron || {};
        renderDomainScope();
    }).catch(error => console.warn('Could not load the observed domains:', error.message));
    renderDomainScope();

    add.addEventListener('click', async () => {
        const tab = shownPanelTab;
        saving = true;
        clearWarning();
        renderDomainScope();
        try {
            await sendPanelAction('addObservedDomain', tab);
        } catch (error) {
            if (shownPanelTab?.id === tab?.id) showWarning(error.message);
        } finally {
            saving = false;
            renderDomainScope();
        }
    });
}

{
    const button = document.getElementById('toggle-page-hud');
    const {clearWarning, showWarning} = warningForAction(button);
    let visible;
    let working = false;
    let revision = 0;

    function updateHudButton() {
        button.disabled = working || visible === undefined || (!visible && !panelAllowsPage(shownPanelTab));
        button.textContent = visible ? 'Hide HUD' : 'Show HUD';
    }

    panelTargetObservers.add(tab => {
        const update = ++revision;
        visible = undefined;
        clearWarning();
        updateHudButton();
        if (!/^https?:\/\//i.test(tab?.url || '')) return;
        const key = hudVisibilityKey(tab.id);
        chrome.storage.session.get(key).then(result => {
            if (update !== revision) return;
            visible = result[key] === true;
            updateHudButton();
        }).catch(error => {
            if (update === revision) showWarning(error.message);
        });
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.observatron) updateHudButton();
        const update = shownPanelTab && changes[hudVisibilityKey(shownPanelTab.id)];
        if (area !== 'session' || !update || !/^https?:\/\//i.test(shownPanelTab.url || '')) return;
        ++revision;
        visible = update.newValue === true;
        updateHudButton();
    });

    button.addEventListener('click', async () => {
        const tab = shownPanelTab;
        working = true;
        clearWarning();
        updateHudButton();
        try {
            await sendPanelAction('setObservatronHudVisibility', tab, {visible: !visible});
        } catch (error) {
            if (shownPanelTab === tab) showWarning(error.message);
        } finally {
            working = false;
            updateHudButton();
        }
    });
}

if (panelInspectedTabId === undefined) {
    let destinationId;
    watchPanelPageReport(hudDestinationKey, async request => {
        if (!request || request.id === destinationId) return;
        destinationId = request.id;
        const tabId = shownPanelTab.id;
        const {destination} = request;
        try {
            if (destination === 'autoNotes') {
                if (!await showPanelView('notes-tab') || shownPanelTab?.id !== tabId || destinationId !== request.id) return;
                const heading = document.getElementById('notes-collection-heading');
                heading.focus({preventScroll: true});
                heading.scrollIntoView({block: 'start'});
            } else if (Object.hasOwn(hudMonitorDestinations, destination)) {
                if (!await showPanelView('monitors-tab') || shownPanelTab?.id !== tabId || destinationId !== request.id) return;
                monitorTabs.select(hudMonitorDestinations[destination]);
            }
            const key = hudDestinationKey(tabId);
            const current = (await chrome.storage.session.get(key))[key];
            if (current?.id === request.id) await chrome.storage.session.remove(key);
        } catch (error) {
            console.warn('Could not open the HUD destination:', error.message);
        }
    }, request => request);
}

{
    const start = document.getElementById('start-observing');
    const stop = document.getElementById('stop-observing');
    const icon = document.getElementById('observation-icon');
    const status = document.getElementById('observation-status');
    const {clearWarning, showWarning} = warningForAction(start);
    let domain;
    let changing = false;

    function updateControls() {
        const canObserve = /^https?:\/\//i.test(shownPanelTab?.url || '');
        icon.src = domain ? '../icons/green.png' : '../icons/red.png';
        const observed = panelAllowsPage(shownPanelTab) && observedHostname(shownPanelTab.url);
        status.textContent = domain ? (observed ? `Observing ${observed}` : 'Observation running')
            : domain === null ? 'Observation stopped' : 'Checking observation status…';
        start.hidden = Boolean(domain);
        stop.hidden = !domain;
        start.disabled = changing || domain !== null || !canObserve;
        stop.disabled = changing || !domain;
    }

    async function changeObservationFromPanel(action) {
        const restoreFocus = [start, stop].includes(document.activeElement);
        changing = true;
        clearWarning();
        updateControls();
        try {
            const tab = action === 'start' ? await requirePanelTab() : undefined;
            await sendPanelAction('changeObservation', tab, {action});
        } catch (error) {
            showWarning(error.message);
        } finally {
            changing = false;
            updateControls();
            if (restoreFocus && document.activeElement === document.body) {
                (domain ? stop : start).focus({preventScroll: true});
            }
        }
    }

    start.addEventListener('click', () => changeObservationFromPanel('start'));
    stop.addEventListener('click', () => changeObservationFromPanel('stop'));
    panelTargetObservers.add(updateControls);
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.observatronEngagedDomain) {
            domain = changes.observatronEngagedDomain.newValue || null;
            updateControls();
        } else if (area === 'local' && changes.observatron) updateControls();
    });
    chrome.storage.local.get('observatronEngagedDomain').then(({observatronEngagedDomain}) => {
        if (domain === undefined) domain = observatronEngagedDomain || null;
        updateControls();
    }).catch(error => {
        if (domain === undefined) status.textContent = 'Observation status unavailable';
        showWarning(error.message);
    });
}

const targetPageWarning = warningForAction(targetPageCopy);
targetPageCopy.addEventListener('click', async () => {
    const url = shownPanelTab?.url;
    if (!url) return;
    targetPageWarning.clearWarning();
    clearTimeout(targetPageCopyTimer);
    targetPageCopyFeedback.textContent = '';
    try {
        await navigator.clipboard.writeText(url);
        targetPageCopyFeedback.textContent = 'Copied';
        targetPageCopyTimer = setTimeout(() => { targetPageCopyFeedback.textContent = ''; }, 2000);
    } catch (error) {
        targetPageWarning.showWarning(`Could not copy the page URL. ${error.message}`);
    }
});

targetPageNote.addEventListener('click', async () => {
    const url = shownPanelTab?.url;
    if (url && await showPanelView('notes-tab')) appendToNoteDraft(url);
});

async function requirePanelTab() {
    const tab = await getPanelTab();
    if (!Number.isInteger(tab?.id)) throw new Error('Open a page to use this action.');
    return tab;
}

function panelAllowsPage(tab) {
    return Boolean(panelScopeOptions) && isPageInObservedScope(tab?.pendingUrl || tab?.url, panelScopeOptions);
}

async function requireObservedPanelTarget() {
    const tab = await requirePanelTab();
    if (!panelAllowsPage(tab)) throw new Error('This domain is not monitored by Observatron.');
    return tab;
}

async function selectedElementForPanel(tab) {
    let element;
    if (panelInspectedTabId !== undefined) {
        element = await readInspectedElement();
    } else {
        let response;
        try {
            response = await chrome.runtime.sendMessage({type: 'observatronReadSelectedElement', tabId: tab.id});
        } catch {
            // There is no DevTools selection listener for this tab.
        }
        if (!response) throw new Error(elementDevtoolsPort
            ? 'DevTools did not return a selection. Select an element in Elements and try again.'
            : 'Open DevTools on this page and select an element in Elements.');
        if (response.error) throw new Error(response.error);
        element = response.element;
    }

    await verifyPanelElementTarget(tab, element);
    if (!element) throw new Error('Select an element in DevTools → Elements on this page.');
    return element;
}

async function verifyPanelElementTarget(tab, element) {
    const current = await getPanelTab();
    if (current?.id !== tab.id || current.url !== tab.url ||
        (current.pendingUrl && current.pendingUrl !== tab.url) || (element && element.pageUrl !== tab.url)) {
        throw new Error('The target page changed. Select the element again on the current page.');
    }
}

async function activeElementForPanel(tab) {
    if (!/^https?:\/\//i.test(tab.url || '')) throw new Error('Open an HTTP or HTTPS page and click an element first.');

    const frames = await activePageFrames(tab.id);
    const getClick = (frame, time) => chrome.tabs.sendMessage(tab.id, {
        type: 'observatronClickedElement', pageUrl: tab.url, time
    }, {documentId: frame.documentId}).catch(() => undefined);
    const replies = (await Promise.all(frames.map(async frame => {
        const click = await getClick(frame);
        return click && {...click, frame};
    }))).filter(Boolean);
    const last = mostRecentClick(replies);
    if (!last) {
        if (!replies.length) throw new Error('Reload the target page, then click the element and try again.');
        throw new Error('Click an element on the target page, then try again.');
    }
    const element = (await getClick(last.frame, last.time))?.element;
    await verifyPanelElementTarget(tab, element);
    if (!element) throw new Error('The clicked element changed. Click it again and retry.');
    return element;
}

async function sendPanelAction(method, tab, details = {}) {
    const noResponse = method === 'capturePanelElementScreenshot'
        ? 'Observatron did not confirm the element screenshot. Reload the extension and try again.' : undefined;
    const response = await chrome.runtime.sendMessage({method, tabId: tab?.id, pageUrl: tab?.url, ...details})
        .catch(error => { throw new Error(noResponse || error.message); });
    if (!response?.success) throw new Error(response?.error || noResponse || 'Observatron could not complete this action.');
    return response;
}

const includeNoteElementScreenshot = document.getElementById('withElementScreenshot');
const includeNoteScreenshot = document.getElementById('withScreenshot');
const noteScreenshotSource = document.getElementById('note-screenshot-source');
const noteScreenshotSourceSetting = document.getElementById('note-screenshot-source-setting');
const noteEditor = document.getElementById('note-editor');
const noteDraft = document.getElementById('noteText');
const newNoteButton = document.getElementById('new-note');
const noteLocatorScreenshots = document.getElementById('note-locator-screenshots');
const includeNoteLocatorScreenshots = document.getElementById('withLocatorScreenshots');
const saveNoteButton = document.getElementById('saveNote');
const noteRegionList = document.getElementById('note-region-attachments');
const noteRecordingList = document.getElementById('note-recording-attachments');
const monitorNoteFeedback = warningForAction(document.getElementById('monitor-notes-heading'));
let monitorDraft;
let noteRegions = [];
let noteRecordings = [];

function setNoteEditorOpen(open) {
    noteEditor.hidden = !open;
    if (monitorDraft) return;
    newNoteButton.parentElement.hidden = open;
    if (open) {
        const section = noteEditor.closest('#observatron-notes');
        if (section) section.open = true;
    }
}

newNoteButton.addEventListener('click', () => {
    setNoteEditorOpen(true);
    warningForAction(saveNoteButton).clearWarning();
    noteDraft.focus();
});

function closeNoteEditor() {
    setNoteEditorOpen(false);
    newNoteButton.focus();
}

function updateNoteLocatorScreenshots() {
    const hasLocators = readNoteLocators(noteDraft.value).length > 0;
    if (!hasLocators || noteLocatorScreenshots.hidden) includeNoteLocatorScreenshots.checked = hasLocators;
    noteLocatorScreenshots.hidden = !hasLocators;
}

noteDraft.addEventListener('input', updateNoteLocatorScreenshots);

function renderNoteRegions() {
    noteRegionList.hidden = noteRegions.length === 0;
    noteRegionList.replaceChildren(...noteRegions.map((region, index) => {
        const row = document.createElement('li');
        const preview = document.createElement('img');
        preview.src = region.url;
        const label = `Region ${index + 1} (${region.width} × ${region.height})`;
        preview.alt = label;
        preview.title = region.pageUrl;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove ${label}`);
        remove.addEventListener('click', () => {
            if (!saveNoteButton.disabled) removeNoteRegions([region]);
        });
        row.append(preview, label, remove);
        return row;
    }));
}

function removeNoteRegions(regions) {
    for (const region of regions) URL.revokeObjectURL(region.url);
    noteRegions = noteRegions.filter(region => !regions.includes(region));
    renderNoteRegions();
}

async function addNoteRegion(result, tab) {
    const response = await fetch(result.image);
    const url = URL.createObjectURL(await response.blob());
    noteRegions.push({url, pageUrl: tab.url, width: result.width, height: result.height});
    renderNoteRegions();
}

function renderNoteRecordings() {
    noteRecordingList.hidden = Boolean(monitorDraft) || noteRecordings.length === 0;
    if (noteRecordingList.hidden) {
        noteRecordingList.replaceChildren();
        return;
    }
    noteRecordingList.replaceChildren(...noteRecordings.map(filename => {
        const row = document.createElement('li');
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', `Remove recording ${filename} from draft`);
        remove.addEventListener('click', () => {
            if (saveNoteButton.disabled) return;
            noteRecordings = noteRecordings.filter(recording => recording !== filename);
            renderNoteRecordings();
        });
        row.append(filename, ' ', remove);
        return row;
    }));
}

async function addRecordingToNoteDraft(filename, pageUrl) {
    noteRecordings.push(filename);
    const text = `Region recording\nPage: ${pageUrl}`;
    if (monitorDraft) {
        monitorDraft.text = [monitorDraft.text, text].filter(Boolean).join('\n\n');
        return;
    }
    renderNoteRecordings();
    appendToNoteDraft(text);
    if (await showPanelView('notes-tab')) noteDraft.focus();
}

function appendToMonitorNoteDraft(text, locatorFindings) {
    if (monitorDraft || saveNoteButton.disabled || selectingRegion || !panelAllowsPage(shownPanelTab)) return;
    const placeholder = document.createComment('Note editor');
    noteEditor.before(placeholder);
    monitorDraft = {placeholder, tab: shownPanelTab, editorOpen: !noteEditor.hidden,
        text: noteDraft.value, pageScreenshot: includeNoteScreenshot.checked,
        elementScreenshot: includeNoteElementScreenshot.checked, source: noteScreenshotSource.value, regions: noteRegions,
        locatorScreenshots: includeNoteLocatorScreenshots.checked, locatorFindings};
    monitorNoteFeedback.clearWarning();
    warningForAction(saveNoteButton).clearWarning();
    noteDraft.value = '';
    updateNoteLocatorScreenshots();
    includeNoteScreenshot.checked = false;
    includeNoteElementScreenshot.checked = false;
    noteScreenshotSourceSetting.hidden = true;
    noteRegions = [];
    renderNoteRegions();
    renderNoteRecordings();
    monitorNoteDialog.append(noteEditor);
    setNoteEditorOpen(true);
    monitorNoteDialog.showModal();
    appendToNoteDraft(text);
}

monitorNoteDialog.addEventListener('cancel', event => {
    if (saveNoteButton.disabled) event.preventDefault();
});

monitorNoteDialog.addEventListener('close', () => {
    const saved = monitorDraft;
    monitorDraft = undefined;
    removeNoteRegions(noteRegions);
    noteRegions = saved.regions;
    renderNoteRegions();
    renderNoteRecordings();
    noteDraft.value = saved.text;
    updateNoteLocatorScreenshots();
    includeNoteLocatorScreenshots.checked = saved.locatorScreenshots;
    includeNoteScreenshot.checked = saved.pageScreenshot;
    includeNoteElementScreenshot.checked = saved.elementScreenshot;
    noteScreenshotSource.value = saved.source;
    noteScreenshotSourceSetting.hidden = !saved.elementScreenshot;
    warningForAction(saveNoteButton).clearWarning();
    saved.placeholder.replaceWith(noteEditor);
    setNoteEditorOpen(saved.editorOpen || Boolean(saved.text));
});

includeNoteElementScreenshot.addEventListener('change', () => {
    noteScreenshotSourceSetting.hidden = !includeNoteElementScreenshot.checked;
    if (includeNoteElementScreenshot.checked) {
        const active = document.getElementById('addActiveElement');
        const selected = document.getElementById('addSelectedElement');
        noteScreenshotSource.value = (panelInspectedTabId !== undefined || (active.disabled && !selected.disabled))
            ? 'selected' : 'active';
    }
});

registerPanelAction('saveNote', async () => {
    const noteText = noteDraft.value;
    if (!noteText.trim()) return;
    const regions = [...noteRegions];
    const recordings = monitorDraft ? [] : [...noteRecordings];

    const withScreenshot = includeNoteScreenshot.checked;
    const withElementScreenshot = includeNoteElementScreenshot.checked;
    const withLocatorScreenshots = includeNoteLocatorScreenshots.checked && readNoteLocators(noteText).length > 0;
    const warnings = [];
    let tab;
    let element;
    if (withScreenshot || withElementScreenshot || withLocatorScreenshots) {
        try {
            tab = monitorDraft?.tab ?? await requireObservedPanelTarget();
        } catch (error) {
            warnings.push(`Could not attach the requested screenshot. ${error.message}`);
        }
    }
    if (tab && withElementScreenshot) {
        const readElement = noteScreenshotSource.value === 'selected' ? selectedElementForPanel : activeElementForPanel;
        try {
            element = await readElement(tab);
        } catch (error) {
            warnings.push(`Could not attach the element screenshot. ${error.message}`);
        }
    }
    const capturePageScreenshot = Boolean(tab && withScreenshot);
    const captureLocatorScreenshots = Boolean(tab && withLocatorScreenshots);
    const {attachmentErrors} = await sendPanelAction('saveNote', tab, {
        noteText, capturePageScreenshot, element, source: monitorDraft ? 'monitor' : undefined,
        captureLocatorScreenshots, locatorFindings: monitorDraft?.locatorFindings,
        regionAttachments: regions.map(region => region.url), recordings
    });
    if (noteDraft.value === noteText) noteDraft.value = '';
    updateNoteLocatorScreenshots();
    removeNoteRegions(regions);
    noteRecordings = noteRecordings.filter(filename => !recordings.includes(filename));
    renderNoteRecordings();
    if (Array.isArray(attachmentErrors)) warnings.push(...attachmentErrors);
    else if (capturePageScreenshot || element || captureLocatorScreenshots) {
        warnings.push('Observatron did not confirm the screenshot. Reload the extension before capturing again.');
    }
    const warning = warnings.length ? `Note saved. ${warnings.join(' ')}` : undefined;
    if (monitorDraft) {
        monitorNoteDialog.close();
        if (warning) monitorNoteFeedback.showWarning(warning);
        return;
    }
    if (!warning && !noteDraft.value && !noteRegions.length && !noteRecordings.length) closeNoteEditor();
    return warning;
});

document.getElementById('cancelNote').addEventListener('click', () => {
    if (saveNoteButton.disabled) return;
    if (monitorDraft) {
        monitorNoteDialog.close();
    } else {
        noteDraft.value = '';
        updateNoteLocatorScreenshots();
        removeNoteRegions(noteRegions);
        noteRecordings = [];
        renderNoteRecordings();
        closeNoteEditor();
    }
});

registerPanelAction('attach-region-screenshot', async () => {
    if (saveNoteButton.disabled) return;
    saveNoteButton.disabled = true;
    try {
        const tab = await requireObservedPanelTarget();
        if (monitorDraft && (tab.id !== monitorDraft.tab.id || tab.url !== monitorDraft.tab.url)) {
            throw new Error('Return to the page that produced this finding before selecting a region.');
        }
        const result = await selectRegionScreenshot(tab, false);
        if (result) await addNoteRegion(result, tab);
    } finally {
        saveNoteButton.disabled = false;
    }
});

registerPanelAction('capture-region', async () => {
    const status = document.getElementById('region-capture-status');
    const withNote = document.getElementById('region-with-note').checked;
    status.hidden = true;
    const tab = await requireObservedPanelTarget();
    const result = await selectRegionScreenshot(tab, !withNote);
    if (!result) return;
    if (withNote) {
        await addNoteRegion(result, tab);
        await showPanelView('notes-tab');
        appendToNoteDraft(`Region screenshot\nPage: ${tab.url}`);
    } else if (!result.warning) {
        status.textContent = 'Region PNG and event JSON saved.';
        status.hidden = false;
    }
    return result.warning;
});

registerPanelAction('takeScreenshot', async () => sendPanelAction('takeScreenshot', await requirePanelTab()));
registerPanelAction('savePage', async () => sendPanelAction('savePage', await requirePanelTab()));

for (const [buttonId, readElement] of [
    ['takeActiveElementScreenshot', activeElementForPanel],
    ['takeElementScreenshot', selectedElementForPanel]
]) {
    registerPanelAction(buttonId, async () => {
        const tab = await requirePanelTab();
        const element = await readElement(tab);
        await sendPanelAction('capturePanelElementScreenshot', tab, {element});
    });
}

registerPanelAction('takeSelectorScreenshot', async () => {
    const selector = document.getElementById('element-screenshot-selector').value.trim();
    if (!selector) throw new Error('Enter a CSS selector.');
    const tab = await requirePanelTab();
    await sendPanelAction('capturePanelElementScreenshot', tab, {
        element: {selector, pageUrl: tab.url, elementUrl: tab.url, singleMatch: true}
    });
});

function addElementToDraft(element) {
    const source = ['Page: ' + element.pageUrl];
    if (element.inFrame) source.push('Frame: ' + element.elementUrl);
    const html = ['```html', element.outerHTML, '```'].join('\n');
    appendToNoteDraft([source.join('\n'), html, 'CSS Selector: ' + element.selector, element.description].join('\n\n'));
}

registerPanelAction('addSelectedElement', async () => {
    addElementToDraft(await selectedElementForPanel(await requirePanelTab()));
});

registerPanelAction('addActiveElement', async () => {
    addElementToDraft(await activeElementForPanel(await requirePanelTab()));
});

// Session name functionality
function loadSessionName() {
    chrome.storage.local.get(['observatron'], function(result) {
        const options = result.observatron || getDefaultOptions();
        updateSessionDisplay(options);
    });
}



function updateSessionDisplay(options) {
    const sessionName = options && options.sessionName ? options.sessionName : '';
    const sanitizedSession = sanitizeSessionName(sessionName);
    const folderStructure = options && options.folderStructure ? options.folderStructure : 'nested';
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');

    let sessionPath;
    if (folderStructure === 'flat') {
        sessionPath = `${year}-${month}-${day}`;
        if (sanitizedSession) {
            sessionPath += `-${sanitizedSession}`;
        }
        sessionPath += '/';
    } else {
        sessionPath = `observatron/${year}/${month}/${day}/`;
        if (sanitizedSession) {
            sessionPath += `${sanitizedSession}/`;
        }
    }

    document.getElementById('sessionPath').textContent = sessionPath;
    document.getElementById('sidepanelSessionName').value = sessionName;
}

function showSessionNameError(message) {
    const errorDiv = document.getElementById('sessionNameError');
    errorDiv.textContent = message;
    errorDiv.style.display = 'block';
    setTimeout(() => {
        errorDiv.style.display = 'none';
    }, 2000);
}



document.getElementById('editSessionName').addEventListener('click', function() {
    document.getElementById('sessionDisplay').style.display = 'none';
    document.getElementById('sessionEdit').style.display = 'block';
    document.getElementById('sidepanelSessionName').focus();
});

document.getElementById('saveSessionName').addEventListener('click', function() {
    const sessionName = document.getElementById('sidepanelSessionName').value.trim();
    if (sessionName.length <= 20) {
        chrome.storage.local.get(['observatron'], function(result) {
            const options = result.observatron || getDefaultOptions();
            options.sessionName = sessionName;
            chrome.storage.local.set({observatron: options}, function() {
                if (chrome.runtime.lastError) {
                    console.error('Storage set error:', chrome.runtime.lastError);
                    return;
                }
                // Send updated options directly to worker
                chrome.runtime.sendMessage({action: 'updateOptions', options: options});
                loadSessionName(); // Reload from storage
                document.getElementById('sessionDisplay').style.display = 'block';
                document.getElementById('sessionEdit').style.display = 'none';
            });
        });
    } else {
        showSessionNameError('Session name must be 20 characters or less');
    }
});

document.getElementById('cancelSessionEdit').addEventListener('click', function() {
    // Reload the current session name to reset any changes
    loadSessionName();
    document.getElementById('sessionDisplay').style.display = 'block';
    document.getElementById('sessionEdit').style.display = 'none';
});

focusPanelTop();

// Notes collection functionality
let allNotes = [];

function loadNotes() {
    chrome.storage.local.get(['observatron_notes'], function(result) {
        allNotes = result.observatron_notes || [];
        populateTypeFilter();
        filterAndRenderNotes();
    });
}

function populateTypeFilter() {
    const typeFilter = document.getElementById('typeFilter');
    const currentValue = typeFilter.value;

    // Clear existing options except the first 5 (all, note, question, todo, bug)
    const standardOptionCount = standardNoteTypes.length + 1;
    while (typeFilter.options.length > standardOptionCount) {
        typeFilter.remove(standardOptionCount);
    }

    // Get unique display types (remove [] suffix for display)
    const displayTypes = new Set();

    allNotes.forEach(note => {
        const displayType = note.type.endsWith('[]') ? note.type.slice(0, -2) : note.type;
        if (!standardNoteTypes.includes(displayType)) {
            displayTypes.add(displayType);
        }
    });

    // Add custom display types to dropdown
    Array.from(displayTypes).sort().forEach(displayType => {
        const option = document.createElement('option');
        option.value = displayType; // Use display type for filtering
        option.textContent = displayType.charAt(0).toUpperCase() + displayType.slice(1) + 's'; // Pluralize
        typeFilter.appendChild(option);
    });

    // Restore previous selection if it still exists
    if (Array.from(typeFilter.options).some(option => option.value === currentValue)) {
        typeFilter.value = currentValue;
    } else {
        typeFilter.value = 'all';
    }
}

function filterAndRenderNotes() {
    const typeFilter = document.getElementById('typeFilter').value;
    const statusFilter = document.getElementById('statusFilter').value;
    const activeFilters = [typeFilter, statusFilter].filter(value => value !== 'all').length;
    document.getElementById('active-note-filters').textContent = activeFilters ? ` (${activeFilters})` : '';

    let filteredNotes = allNotes;

    // Filter by type (handle [] suffix)
    if (typeFilter !== 'all') {
        filteredNotes = filteredNotes.filter(note => {
            const displayType = note.type.endsWith('[]') ? note.type.slice(0, -2) : note.type;
            return displayType === typeFilter;
        });
    }

    // Filter by status
    if (statusFilter !== 'all') {
        filteredNotes = filteredNotes.filter(note => {
            const effectiveStatus = note.type === 'note' ? 'closed' : note.status;
            return effectiveStatus === statusFilter;
        });
    }

    renderNotes(filteredNotes);
    renderMonitorNoteLinks();
}

function renderMonitorNoteLinks() {
    const list = document.getElementById('monitor-note-links');
    const notes = allNotes.filter(note => note.source === 'monitor').sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    document.getElementById('monitor-notes-empty').hidden = notes.length > 0;
    list.replaceChildren(...notes.map(note => {
        const row = document.createElement('li');
        const link = document.createElement('a');
        link.href = `#note-${encodeURIComponent(note.id)}`;
        link.textContent = notePreview(note.text);
        link.addEventListener('click', event => {
            event.preventDefault();
            void openMonitorNote(note.id);
        });
        const state = document.createElement('span');
        state.className = 'note-state';
        state.dataset.state = note.status === 'open' && isClosableNoteType(note.type) ? 'open' : 'closed';
        state.textContent = state.dataset.state === 'open' ? 'Open' : 'Closed';
        row.append(link, state);
        return row;
    }));
}

async function openMonitorNote(noteId) {
    if (!await showPanelView('notes-tab')) return;
    const selector = `.note-item[data-note-id="${CSS.escape(String(noteId))}"]`;
    if (!document.querySelector(selector)) clearFilters();
    const target = document.querySelector(selector);
    if (!target) return;
    target.open = true;
    target.querySelector('summary').focus({preventScroll: true});
    target.scrollIntoView({block: 'start'});
}

function notePreview(text) {
    return text.trimStart().split(/\r?\n/, 1)[0] || 'Empty note';
}

function renderNotes(notes) {
    const container = document.getElementById('notes-container');
    const openIds = new Set([...container.querySelectorAll('.note-item[open]')].map(item => item.dataset.noteId));
    const focusedNote = document.activeElement?.closest('.note-item')?.dataset.noteId;
    const sorted = [...notes].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    const empty = document.getElementById('saved-notes-empty');
    const count = document.getElementById('saved-notes-count');
    const countText = notes.length === allNotes.length
        ? notes.length + (notes.length === 1 ? ' note' : ' notes')
        : notes.length + ' of ' + allNotes.length + ' notes';
    if (count.textContent !== countText) count.textContent = countText;
    empty.hidden = notes.length > 0;
    empty.textContent = allNotes.length ? 'No notes match these filters.' : 'No notes yet.';
    container.hidden = !notes.length;
    container.replaceChildren(...sorted.map(note => renderSavedNote(note, openIds.has(String(note.id)))));

    if (focusedNote !== undefined) {
        const current = [...container.querySelectorAll('.note-item')].find(item => item.dataset.noteId === focusedNote);
        const target = current?.querySelector('summary') ?? document.getElementById('notes-collection-heading');
        target.focus({preventScroll: true});
    }
}

const noteTypeLabels = {note: 'Note', question: 'Question', todo: 'To-do', bug: 'Bug'};

function renderSavedNote(note, open) {
    const item = document.createElement('li');
    const entry = document.createElement('details');
    entry.className = 'note-item';
    entry.dataset.noteId = note.id;
    entry.open = open;

    const summary = document.createElement('summary');
    summary.className = 'note-summary';
    const heading = document.createElement('span');
    const title = document.createElement('span');
    title.className = 'note-summary-title';
    title.textContent = notePreview(note.text);
    const meta = document.createElement('span');
    meta.className = 'note-summary-meta';
    const type = document.createElement('span');
    const displayType = note.type.replace(/\[\]$/, '');
    type.textContent = Object.hasOwn(noteTypeLabels, displayType) ? noteTypeLabels[displayType] : displayType;
    meta.append(type);

    const closable = isClosableNoteType(note.type);
    if (closable) {
        const state = document.createElement('span');
        state.className = 'note-state';
        state.dataset.state = note.status === 'open' ? 'open' : 'closed';
        state.textContent = state.dataset.state === 'open' ? 'Open' : 'Closed';
        meta.append(state);
    }
    const date = new Date(note.timestamp);
    if (!Number.isNaN(date.valueOf())) {
        const time = document.createElement('time');
        time.className = 'note-summary-time';
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
        meta.append(time);
    }
    heading.append(title, meta);
    summary.append(heading);

    const content = document.createElement('div');
    content.className = 'note-content';
    const text = document.createElement('p');
    text.className = 'note-text';
    text.textContent = note.text;
    const timestamp = document.createElement('small');
    timestamp.textContent = date.toLocaleString();
    content.append(text, timestamp);

    if (note.closingNote) {
        const closing = document.createElement('p');
        closing.className = 'note-closure';
        closing.textContent = 'Closing note: ' + note.closingNote;
        content.append(closing);
    }
    if (Array.isArray(note.recordings) && note.recordings.length) {
        const recordings = document.createElement('ul');
        recordings.className = 'note-recordings';
        recordings.setAttribute('aria-label', 'Attached recordings');
        for (const filename of note.recordings) {
            const recording = document.createElement('li');
            recording.textContent = filename;
            recordings.append(recording);
        }
        content.append(recordings);
    }

    if (closable || (note.status === 'open' && note.type !== 'note')) {
        const commands = document.createElement('div');
        commands.className = 'note-commands control-row';
        content.append(commands);
        if (closable) {
            const statusButton = document.createElement('button');
            statusButton.type = 'button';
            statusButton.textContent = note.status === 'open' ? 'Close Note' : 'Reopen Note';
            const error = document.createElement('p');
            error.className = 'note-edit-error';
            error.setAttribute('role', 'alert');
            statusButton.addEventListener('click', () => {
                if (note.status === 'open') showClosingNoteInput(content, note, statusButton);
                else void setSavedNoteStatus(note.id, 'open', statusButton, error);
            });
            commands.append(statusButton);
            content.append(error);
        }
        if (note.status === 'open' && note.type !== 'note') addNoteTypeEditor(content, commands, note);
    }
    entry.append(summary, content);
    item.append(entry);
    return item;
}

function addNoteTypeEditor(content, commands, note) {
    const change = document.createElement('button');
    change.type = 'button';
    change.textContent = 'Change Type';
    const form = document.createElement('form');
    form.className = 'note-type-editor';
    form.hidden = true;

    const label = document.createElement('label');
    const type = document.createElement('select');
    const existing = new Set(allNotes.map(item => item.type));
    for (const value of [...standardNoteTypes, ...[...existing].filter(value => !standardNoteTypes.includes(value)).sort()]) {
        const name = Object.hasOwn(noteTypeLabels, value) ? noteTypeLabels[value]
            : value.endsWith('[]') ? `${value.slice(0, -2)} (open/close)` : value;
        type.add(new Option(name + (isClosableNoteType(value) ? '' : ' (closes note)'), value));
    }
    type.add(new Option('Custom type…', ''));
    type.value = note.type;
    label.append('Type ', type);

    const customLabel = document.createElement('label');
    const custom = document.createElement('input');
    custom.maxLength = 18;
    custom.placeholder = 'e.g. task[]';
    custom.required = true;
    customLabel.append('Custom type ', custom, ' Use [] to keep the note open.');
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save Type';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const error = document.createElement('p');
    error.className = 'note-edit-error';
    error.setAttribute('role', 'alert');
    const actions = document.createElement('div');
    actions.className = 'note-edit-actions control-row';
    actions.append(cancel, save);
    form.append(label, customLabel, actions, error);

    function showCustomInput() {
        const useCustomType = type.value === '';
        custom.disabled = !useCustomType;
        customLabel.hidden = !useCustomType;
    }

    change.addEventListener('click', () => {
        form.hidden = false;
        change.hidden = true;
        type.focus();
    });
    type.addEventListener('change', showCustomInput);
    cancel.addEventListener('click', () => {
        form.reset();
        type.value = note.type;
        showCustomInput();
        error.textContent = '';
        form.hidden = true;
        change.hidden = false;
        change.focus();
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        save.disabled = true;
        error.textContent = '';
        try {
            const customType = type.value === '';
            if (type.value === note.type) {
                cancel.click();
                return;
            }
            await sendPanelAction('changeNoteType', undefined, {noteId: note.id, noteType: customType ? custom.value : type.value, customType});
            if (form.isConnected) cancel.click();
        } catch (failure) {
            error.textContent = failure.message;
        } finally {
            save.disabled = false;
        }
    });
    showCustomInput();
    commands.append(change);
    content.append(form);
}

async function setSavedNoteStatus(noteId, status, button, error, closingNote) {
    button.disabled = true;
    error.textContent = '';
    try {
        await sendPanelAction('setNoteStatus', undefined, {noteId, status, closingNote});
    } catch (failure) {
        error.textContent = failure.message;
    } finally {
        button.disabled = false;
    }
}

function showClosingNoteInput(content, note, statusButton) {
    const form = document.createElement('form');
    form.className = 'note-close-fields';
    const label = document.createElement('label');
    const input = document.createElement('textarea');
    input.rows = 2;
    input.value = note.closingNote ?? '';
    input.placeholder = 'e.g., fixed in JIRA-123';
    label.append('Closing note (optional)', input);

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
        form.remove();
        statusButton.hidden = false;
        statusButton.focus();
    });
    const confirm = document.createElement('button');
    confirm.type = 'submit';
    confirm.textContent = 'Confirm Close';
    const actions = document.createElement('div');
    actions.className = 'note-edit-actions control-row';
    actions.append(cancel, confirm);
    const error = document.createElement('p');
    error.className = 'note-edit-error';
    error.setAttribute('role', 'alert');
    form.append(label, actions, error);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        cancel.disabled = true;
        try {
            await setSavedNoteStatus(note.id, 'closed', confirm, error, input.value);
        } finally {
            cancel.disabled = false;
        }
    });

    statusButton.hidden = true;
    content.append(form);
    input.focus();
}

// Listen for storage changes to update notes and session display
chrome.storage.onChanged.addListener(function(changes, namespace) {
    if (namespace === 'local') {
        if (changes.observatron_notes) {
            allNotes = changes.observatron_notes.newValue || [];
            populateTypeFilter();
            filterAndRenderNotes();
        }
        if (changes.observatron) {
            // Update session display when options change (session name or folder structure)
            const options = changes.observatron.newValue || getDefaultOptions();
            updateSessionDisplay(options);
        }
    }
});

// Background processes status
function updateQueueStatus() {
    chrome.storage.session.get(['brokenLinkQueue', 'brokenImageQueue'], function(result) {
        const linkQueue = result.brokenLinkQueue || [];
        const imageQueue = result.brokenImageQueue || [];
        document.getElementById('linkQueueLength').textContent = linkQueue.length;
        document.getElementById('imageQueueLength').textContent = imageQueue.length;
    });
}

// Load notes on page load
document.addEventListener('DOMContentLoaded', function() {
    loadNotes();
    if (panelInspectedTabId === undefined) {
        // Take Note opens this page as a standalone browser tab.
        void chrome.tabs.getCurrent().then(async tab => {
            if (tab?.url === location.href && await showPanelView('notes-tab')) newNoteButton.click();
        }).catch(() => {});
    }
    loadSessionName();
    updateQueueStatus(); // Initial update
    setInterval(updateQueueStatus, 2000); // Update every 2 seconds
    document.getElementById('saveNotes').addEventListener('click', saveNotesAs);
    document.getElementById('loadNotes').addEventListener('click', () => {
        document.getElementById('notesFileInput').click();
    });
    document.getElementById('notesFileInput').addEventListener('change', loadNotesFromFile);
    document.getElementById('clearNotes').addEventListener('click', clearNotes);

    // Add filter event listeners
    document.getElementById('typeFilter').addEventListener('change', filterAndRenderNotes);
    document.getElementById('statusFilter').addEventListener('change', filterAndRenderNotes);
    document.getElementById('clearFilters').addEventListener('click', clearFilters);
});

function clearFilters() {
    document.getElementById('typeFilter').value = 'all';
    document.getElementById('statusFilter').value = 'all';
    filterAndRenderNotes();
}

function loadNotesFromFile(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const loadedNotes = JSON.parse(e.target.result);

            // Validate that it's an array
            if (!Array.isArray(loadedNotes)) {
                throw new Error('Invalid format: expected an array of notes');
            }

            // Basic validation of note structure
            for (const note of loadedNotes) {
                if (!note.id || !note.text || !note.type || !note.timestamp) {
                    throw new Error('Invalid note structure: missing required fields');
                }
                // Allow all types - validation happens at creation time
            }

            // If validation passes, confirm replacement
            const confirmed = confirm(`Found ${loadedNotes.length} notes in the file. This will replace all existing notes. Continue?`);
            if (confirmed) {
                // Save to storage
                chrome.storage.local.set({observatron_notes: loadedNotes}, function() {
                    // Update memory
                    allNotes = loadedNotes;
                    // Update UI
                    populateTypeFilter();
                    filterAndRenderNotes();
                    console.log(`Loaded ${loadedNotes.length} notes from file`);
                    alert(`Successfully loaded ${loadedNotes.length} notes from file.`);
                });
            }
        } catch (error) {
            alert('Error loading notes: ' + error.message);
            console.error('Error loading notes:', error);
        }
    };

    reader.onerror = function() {
        alert('Error reading file');
    };

    reader.readAsText(file);

    // Clear the input so the same file can be selected again
    event.target.value = '';
}

function clearNotes() {
    const confirmed = confirm('Are you sure you want to clear all notes? This action cannot be undone.');
    if (confirmed) {
        // Clear from storage
        chrome.storage.local.remove(['observatron_notes'], function() {
            // Clear from memory
            allNotes = [];
            // Update UI
            populateTypeFilter(); // This will clear custom types from filter
            filterAndRenderNotes();
            console.log('All notes cleared');
        });
    }
}



function saveNotesAs() {
    const format = document.getElementById('exportFormat').value;

    chrome.storage.local.get(['observatron_notes'], function(result) {
        const notes = result.observatron_notes || [];

        if (notes.length === 0) {
            alert('No notes to save.');
            return;
        }

        let content, mimeType, extension;

        if (format === 'json') {
            // JSON format
            content = JSON.stringify(notes, null, 2);
            mimeType = 'application/json';
            extension = 'json';
        } else {
            // Text format (default)
            // Sort notes by creation time (oldest first)
            const sortedNotes = [...notes].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

            content = '';
            sortedNotes.forEach(note => {
                const date = new Date(note.timestamp);
                const formattedDate = date.toLocaleString(); // Readable date/time
                const displayType = note.type.endsWith('[]') ? note.type.slice(0, -2) : note.type;
                const noteType = displayType.toUpperCase();

                // Add status for special notes (question, todo, bug, custom closable)
                const isSpecialNote = ['question', 'todo', 'bug'].includes(note.type) || note.type.endsWith('[]');
                const statusText = isSpecialNote ? ` : ${note.status.toUpperCase()}` : '';

                content += `${formattedDate}: ${noteType}${statusText}\n\n`;
                content += `${note.text}\n`;

                // Add closing note if present
                if (note.closingNote) {
                    content += `\nClosed: ${note.closingNote}\n`;
                }

                // Add screenshot filenames if any
                if (note.screenshots && note.screenshots.length > 0) {
                    content += '\nScreenshots:\n';
                    note.screenshots.forEach(filename => {
                        content += `- ${filename}\n`;
                    });
                }

                if (Array.isArray(note.recordings) && note.recordings.length) {
                    content += '\nRecordings:\n';
                    note.recordings.forEach(filename => {
                        content += `- ${filename}\n`;
                    });
                }

                content += '\n';
            });
            mimeType = 'text/plain';
            extension = 'txt';
        }

        // Create blob and download
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);

        const filename = `observatron_notes_${new Date().toISOString().split('T')[0]}.${extension}`;

        chrome.downloads.download({
            url: url,
            filename: filename,
            saveAs: true
        }, function(downloadId) {
            if (chrome.runtime.lastError) {
                console.warn('Download failed:', chrome.runtime.lastError.message);
            } else {
                console.log('Notes saved as:', filename);
            }
        });
    });
}
