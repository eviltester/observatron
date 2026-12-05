const el = id => document.getElementById(id);
const overview = document.querySelector('.overview');
const errorMessage = el('error');
const detail = el('detail');
const eventDetail = el('event-detail');
const eventList = el('events');
const eventLayout = el('session-events');
const compactEventLayout = matchMedia('(max-width: 760px)');
const filters = el('filters');
const pairingDialog = el('pairing-dialog');
const pairingStatus = el('pairing-status');
const pairingKey = el('pairing-key');
const showKey = el('show-key');
const views = [...document.querySelectorAll('[data-view]')];
const labels = {action: 'User action', page: 'Page', request: 'HTTP request', console: 'Console', review: 'Review',
    finding: 'Monitor finding', note: 'Note', attachment: 'Evidence', 'capture-gap': 'Recording gap', session: 'Session'};
const route = location.pathname.replace(/\/$/, '');
const sessionId = /^\/session\/([^/]+)$/.exec(route)?.[1];
const archivePage = route === '/sessions';
const archivesPage = route === '/archives';
const searchPage = route === '/search';
const comparePage = route === '/compare';
const pageQuery = new URLSearchParams(location.search);
if (!route) el('nav-home').setAttribute('aria-current', 'page');
if (archivePage) {
    el('nav-sessions').setAttribute('aria-current', 'page');
    el('session-list-title').textContent = 'Sessions';
    el('all-sessions').hidden = true;
    el('import-session-link').hidden = false;
    document.title = 'Sessions | Observatron Server';
}
if (archivesPage) {
    el('nav-archives').setAttribute('aria-current', 'page');
    document.title = 'Archives | Observatron Server';
}
if (searchPage || comparePage) {
    const label = searchPage ? 'Search' : 'Compare';
    el('nav-' + label.toLowerCase()).setAttribute('aria-current', 'page');
    document.title = label + ' | Observatron Server';
}
let view = 'timeline';
let activeCheckpoint;
let selectedEvent;
let currentEvents = [];
let next;
let version = 0;
let refreshing = false;
let selectionVersion = 0;
const selectedNotes = new Set();
const excludedNotes = new Set();
let refreshSelectedNote = false;
let pairingReady = false;
let dashboardAccess;
let sessionListVersion;
let triageVersion = 0;
let triageNext;
let triageExtended = false;
let requestedEvent = pageQuery.get('event');
let queryOptionsLoaded = false;
let searchNext;
let activeComparison;
let savedQueries = [];
let savedQueryRun;
const savedQueryFields = ['q', 'url', 'kind', 'status', 'minBytes'];
const queryChoice = el('saved-query-choice');
const queryScope = el('saved-query-scope');
const queryStart = el('saved-query-start');
const queryEnd = el('saved-query-end');
el('saved-query-kind').replaceChildren(...Array.from(el('kind').options, option => option.cloneNode(true)));
const importPreview = el('import-preview');
const importCopy = el('import-as-copy');
const importButton = el('confirm-import');
let importToken;

function showImportError(message = '') {
    el('import-error').textContent = message;
    el('import-error').hidden = !message;
}

function openImportPreview(preview, title) {
    importToken = preview.token;
    el('import-title').textContent = title;
    el('import-summary').textContent = [preview.name, 'Started ' + moment(preview.startedAt), 'Archived ' + moment(preview.archivedAt), count(preview.events) + ' entries',
        count(preview.evidence) + ' files', storageSize(preview.bytes)].join(' · ');
    el('import-match').hidden = !preview.existingSession && !preview.conflict;
    el('import-match').textContent = preview.existingSession ? 'This archive has already been imported.'
        : 'A session with the same ID exists. You can keep both by importing a separate copy.';
    el('import-copy-setting').hidden = !preview.conflict;
    importCopy.checked = false;
    importButton.textContent = preview.existingSession ? 'Open existing session' : title;
    importButton.disabled = preview.conflict;
    showImportError();
    importPreview.showModal();
}

function element(parent, tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = text;
    parent.append(node);
    return node;
}

function showError(error) {
    errorMessage.textContent = error?.message || '';
    errorMessage.hidden = !error;
}

async function api(path, options) {
    const url = '/api/v1/' + path;
    let response = await fetch(url, options);
    if (response.status === 401) {
        if (!dashboardAccess) {
            dashboardAccess = fetch('/api/v1/dashboard', {method: 'POST'})
                .then(response => {
                    if (!response.ok) throw new Error('Could not open the local dashboard. Restart Observatron Server and try again.');
                }).finally(() => { dashboardAccess = undefined; });
        }
        await dashboardAccess;
        response = await fetch(url, options);
    }
    if (!response.ok) {
        throw Object.assign(new Error((await response.json()).error), {status: response.status});
    }
    return response;
}
const get = path => api(path).then(response => response.json());
const path = suffix => 'sessions/' + sessionId + suffix;
const moment = value => new Date(value).toLocaleString();
const count = value => value.toLocaleString();
const storageSize = bytes => {
    if (bytes < 1024) return count(bytes) + ' B';
    const format = new Intl.NumberFormat(undefined, {maximumFractionDigits: 1});
    return bytes < 1024 ** 2 ? format.format(bytes / 1024) + ' KiB' : format.format(bytes / 1024 ** 2) + ' MiB';
};
const sessionState = session => {
    if (session.state === 'recording') {
        const online = session.syncHealth?.online ?? session.syncOnline;
        return online === true ? 'Syncing' : online === false ? 'Extension offline' : 'Waiting for check-in';
    }
    return ({paused: 'Sync paused', finished: 'Finished'})[session.state] || session.state;
};
const sessionDates = ({startedAt, endedAt}) => [startedAt && 'Started ' + moment(startedAt), endedAt && 'Finished ' + moment(endedAt)].filter(Boolean);
const sessionTiming = session => [session.state !== 'finished' || !session.endedAt ? sessionState(session) : undefined,
    ...sessionDates(session)].filter(Boolean);
const eventLink = (session, id) => '/session/' + encodeURIComponent(session) + '?' + new URLSearchParams({event: id});
const isCheckpoint = event => event.kind === 'note' && event.data.type === 'checkpoint';
const trafficSourceName = event => event.match ? 'Observatron + mitmproxy' : event.data.source === 'mitmproxy' ? 'mitmproxy' : 'Observatron';

async function loadQueryOptions() {
    if (queryOptionsLoaded) return;
    const {sessions, pairingReady: ready} = await get('sessions');
    pairingReady = ready;
    el('pairing').disabled = false;
    const fields = searchPage ? [['search-session', 'session']]
        : [['compare-baseline', 'baseline'], ['compare-candidate', 'candidate']];
    for (const [id, parameter] of fields) {
        const select = el(id);
        select.append(...sessions.map(session => new Option(session.name + ' · ' + moment(session.startedAt), session.id)));
        const value = pageQuery.get(parameter);
        if (sessions.some(session => session.id === value)) select.value = value;
    }
    if (searchPage) {
        el('search-q').value = pageQuery.get('q') ?? '';
        const types = el('search-kind');
        types.append(...Object.entries(labels).map(([value, name]) => new Option(name, value)));
        const kind = pageQuery.get('kind');
        if (Object.hasOwn(labels, kind)) types.value = kind;
    } else {
        if (sessions.length < 2) el('compare-prompt').textContent = 'Sync or import two sessions to compare them.';
        updateCompareSubmit();
    }
    queryOptionsLoaded = true;
}

async function loadSearch(append = false) {
    await loadQueryOptions();
    el('search-page').hidden = false;
    const query = new URLSearchParams(pageQuery);
    if (!query.get('q')?.trim()) return;
    if (append && searchNext) query.set('before', searchNext);
    else query.delete('before');
    const result = await get('search?' + query);
    const list = el('search-results');
    if (!append) list.replaceChildren();
    for (const row of result.results) {
        const item = element(list, 'li');
        const link = element(item, 'a', row.title);
        link.href = eventLink(row.sessionId, row.id);
        element(item, 'small', [row.sessionName, labels[row.kind] || row.kind, moment(row.time), row.tab].filter(Boolean).join(' · '));
        if (row.excerpt) element(item, 'p', row.excerpt);
    }
    el('search-empty').textContent = 'No captured entries match this search.';
    el('search-empty').hidden = list.childElementCount > 0;
    searchNext = result.next;
    el('search-more').hidden = !searchNext;
}

function updateCompareSubmit() {
    const baseline = el('compare-baseline').value;
    const candidate = el('compare-candidate').value;
    el('compare-form').querySelector('button').disabled = !baseline || !candidate || baseline === candidate;
}

function renderComparisonFindings(comparison) {
    const category = el('compare-category').value;
    const section = el('compare-changes');
    section.replaceChildren();
    for (const [key, title] of [['new', 'New'], ['recurring', 'Recurring'], ['resolved', 'Resolved']]) {
        const groups = comparison.changes[key].filter(item => !category || category === item.category);
        const block = element(section, 'section');
        element(block, 'h3', title + ' (' + count(groups.length) + ')');
        if (!groups.length) continue;
        const list = element(block, 'ul');
        list.className = 'comparison-findings';
        for (const group of groups) {
            const item = element(list, 'li');
            element(item, 'strong', group.title);
            element(item, 'small', [comparison.categories[group.category], group.resource].filter(Boolean).join(' · '));
            const links = element(item, 'div');
            links.className = 'header-actions';
            for (const [side, label] of [['baseline', 'Baseline'], ['candidate', 'Candidate']]) {
                if (!group[side]) continue;
                const anchor = element(links, 'a', label + ' · ' + count(group[side].count) +
                    (group[side].count === 1 ? ' occurrence' : ' occurrences'));
                anchor.href = eventLink(comparison[side].id, group[side].event);
            }
        }
    }
}

async function loadComparison() {
    await loadQueryOptions();
    el('compare-page').hidden = false;
    const baseline = pageQuery.get('baseline');
    const candidate = pageQuery.get('candidate');
    if (!baseline || !candidate) return;
    activeComparison = await get('compare?' + new URLSearchParams({baseline, candidate}));
    const settings = el('compare-category');
    const selectedCategory = settings.value;
    settings.replaceChildren(new Option('All categories', ''), ...Object.entries(activeComparison.categories)
        .map(([key, label]) => new Option(label, key)));
    settings.value = selectedCategory;
    const table = el('compare-totals');
    table.querySelectorAll('thead, tbody').forEach(part => part.remove());
    const headings = element(element(table, 'thead'), 'tr');
    element(headings, 'th', 'Event type').scope = 'col';
    const sides = [activeComparison.baseline, activeComparison.candidate];
    for (const session of sides) {
        const heading = element(headings, 'th');
        heading.scope = 'col';
        const link = element(heading, 'a', session.name);
        link.href = '/session/' + session.id;
        const environment = session.environment;
        element(heading, 'small', [moment(session.startedAt), environment?.applicationEnvironment,
            environment?.applicationBuild].filter(Boolean).join(' · '));
    }
    const body = element(table, 'tbody');
    for (const [key, label] of [...Object.entries(labels).filter(([kind]) => kind !== 'session'), ['openBugs', 'Open bugs']]) {
        const row = element(body, 'tr');
        element(row, 'th', label).scope = 'row';
        for (const session of sides) element(row, 'td', count(key === 'openBugs' ? session.openBugs : session.counts[key] ?? 0));
    }
    el('compare-prompt').hidden = true;
    el('comparison').hidden = false;
    renderComparisonFindings(activeComparison);
}

async function loadSessions() {
    const {sessions, capturedBytes, storageBytes, pairingReady: keyExists, syncHealth} = await get('sessions');
    pairingReady = Boolean(keyExists);
    el('pairing').disabled = false;
    if (!archivePage) {
        el('storage').textContent = storageSize(capturedBytes) + ' of session data';
        el('storage').title = storageSize(storageBytes) + ' on disk including the database';
        el('total-sessions').textContent = count(sessions.length);
        for (const field of ['observations', 'notes', 'evidence']) {
            el('total-' + field).textContent = count(sessions.reduce((total, session) => total + session[field], 0));
        }
        overview.hidden = false;
        el('sync-summary').hidden = !pairingReady;
        el('sync-summary').textContent = !syncHealth.clients ? 'Waiting for the extension to check in.'
            : syncHealth.online === 0 ? 'Extension offline · last seen ' + moment(syncHealth.lastSeen)
            : count(syncHealth.online) + (syncHealth.online === 1 ? ' extension connected' : ' extensions connected');
    }
    el('initial').hidden = sessions.length > 0;
    el('session-list').hidden = false;
    el('setup-first').textContent = pairingReady
        ? 'A pairing key is ready. Pairing lets Observatron connect. Session data arrives once session sync is on.'
        : 'Generate a pairing key here to connect Observatron.';
    const displayed = archivePage ? sessions : sessions.slice(0, 5);
    const listVersion = JSON.stringify(displayed);
    if (listVersion !== sessionListVersion) {
        sessionListVersion = listVersion;
        const focus = document.activeElement?.dataset.session;
        el('sessions').replaceChildren();
        for (const session of displayed) {
            const item = element(el('sessions'), 'li');
            const link = element(item, 'a');
            link.href = '/session/' + encodeURIComponent(session.id);
            link.dataset.session = session.id;
            const title = element(link, 'span');
            element(title, 'strong', session.name);
            element(title, 'small', sessionTiming(session).join(' · '));
            const summary = element(link, 'span');
            element(summary, 'small', count(session.observations) + ' captured · ' + count(session.notes) + ' notes');
            if (session.lastActivity !== null) element(summary, 'small', 'Latest activity · ' + moment(session.lastActivity));
            if (focus === session.id) link.focus();
        }
    }
}

async function loadSession() {
    const session = await get(path(''));
    pairingReady = session.pairingReady;
    el('pairing').disabled = false;
    detail.hidden = false;
    document.title = session.name + ' | Observatron Server';
    el('compare-from-session').href = '/compare?' + new URLSearchParams({baseline: sessionId});
    el('session-title').textContent = session.name;
    el('session-meta').textContent = [session.imported && 'Imported snapshot', ...sessionTiming(session), session.environment?.browser,
        session.environment?.browserVersion, session.environment?.os, session.environment?.applicationEnvironment,
        session.environment?.applicationBuild].filter(Boolean).join(' · ');
    el('charter').textContent = session.charter || '';
    el('charter').hidden = !session.charter;
    const hasCaptures = Object.entries(session.totals).some(([kind, value]) => kind !== 'session' && value > 0);
    el('session-message').hidden = hasCaptures;
    el('session-message').textContent = session.state === 'recording'
        ? 'Waiting for captures. Browse an observed domain or save a note in this session.'
        : 'This session has no captured entries yet.';
    el('delete').hidden = session.state !== 'finished';
    el('archive').hidden = session.state !== 'finished';
    el('stop-session').hidden = !['recording', 'paused'].includes(session.state);
    renderSyncHealth(session);
    renderProxyStatus(session.proxyCapture);
    const totals = el('session-totals');
    totals.replaceChildren();
    for (const [kind, label] of [['action', 'Actions'], ['request', 'Requests'], ['console', 'Console'],
        ['finding', 'Monitor findings'], ['note', 'Notes'], ['attachment', 'Evidence']]) {
        const item = element(totals, 'div');
        element(item, 'dt', label);
        element(item, 'dd', (session.totals?.[kind] ?? 0).toLocaleString());
    }
    const tab = el('tab');
    const selected = tab.value;
    tab.replaceChildren(new Option('All tabs', ''), ...session.tabs.map(label => new Option(label, label)));
    if (session.tabs.includes(selected)) tab.value = selected;
}

function renderSyncHealth(session) {
    const {pending, lastUpload, lastSeen, online, tabs, pendingEvidence, gaps, captures} = session.syncHealth;
    const pendingDescription = pending ? count(pending.entries) + ' entries · ' + count(pending.files) + ' files' : 'Unavailable';
    const caption = session.imported ? 'Imported snapshot'
        : session.state === 'finished' ? 'Session finished'
        : session.state === 'paused' ? 'Session syncing paused'
        : online === false ? 'Extension offline. Waiting for it to reconnect.'
        : online === null ? 'Waiting for an extension check-in for this session.'
        : !captures ? 'Connected. Waiting for the first capture.' : 'Extension connected and session syncing.';
    el('sync-health-message').textContent = caption;
    el('sync-gaps').hidden = !gaps;
    el('sync-gaps').textContent = 'Show capture gaps (' + count(gaps) + ')';
    const details = el('session-health');
    details.replaceChildren();
    for (const [label, value] of [['Last upload', lastUpload ? moment(lastUpload) : 'Unavailable'],
        ['Extension last seen', lastSeen ? moment(lastSeen) : 'Unavailable'], ['Pending in extension', pendingDescription],
        ['Pending evidence on server', count(pendingEvidence)], ['Tabs capturing traffic and console', online ? count(tabs) : 'Unavailable']]) {
        const item = element(details, 'div');
        element(item, 'dt', label);
        element(item, 'dd', value);
    }
    const waitingForProxy = ['starting', 'capturing', 'stopping'].includes(session.proxyCapture?.state);
    const waitingForUploads = Boolean(pendingEvidence || pending?.entries || pending?.files || waitingForProxy);
    const archive = el('archive');
    if (!archive.hasAttribute('data-busy')) archive.disabled = waitingForUploads;
    archive.title = waitingForProxy ? 'Wait for proxy capture to finish before archiving.'
        : waitingForUploads ? 'Wait for this session’s uploads to finish before archiving.' : '';
}

function renderProxyStatus(proxy) {
    const status = el('proxy-capture-status');
    status.hidden = !proxy || proxy.state === 'off';
    status.classList.toggle('danger', proxy?.state === 'error' || Boolean(proxy?.warning));
    if (status.hidden) return;
    const label = {starting: 'Starting mitmproxy', capturing: proxy.mode === 'live' ? 'Collecting proxy traffic live' : 'Staging proxy traffic for import',
        stopping: 'Finishing proxy capture', complete: 'Proxy capture complete', error: proxy.error}[proxy.state];
    status.textContent = [label, proxy.entries === undefined ? '' : count(proxy.entries) + ' requests', proxy.warning].filter(Boolean).join(' · ');
}

async function loadArchives() {
    const {archives, pairingReady: ready} = await get('archives');
    pairingReady = ready;
    el('pairing').disabled = false;
    el('archive-list').hidden = false;
    el('no-archives').hidden = archives.length > 0;
    const listVersion = JSON.stringify(archives);
    if (sessionListVersion === listVersion) return;
    sessionListVersion = listVersion;
    const list = el('archives');
    list.replaceChildren();
    for (const archive of archives) {
        const row = element(list, 'li');
        const title = element(row, 'div');
        element(title, 'strong', archive.name);
        element(title, 'small', 'Archived ' + moment(archive.archivedAt));
        element(title, 'small', [count(archive.events) + ' entries', count(archive.evidence) + ' files',
            storageSize(archive.bytes)].join(' · '));
        const controls = element(row, 'div');
        controls.className = 'header-actions';
        const download = element(controls, 'a', 'Download ZIP');
        download.href = '/api/v1/archives/' + encodeURIComponent(archive.id) + '/download';
        download.setAttribute('aria-label', 'Download ZIP for ' + archive.name);
        const restore = element(controls, 'button', 'Restore session');
        restore.type = 'button';
        restore.addEventListener('click', async () => {
            restore.disabled = true;
            try {
                const response = await api('archives/' + encodeURIComponent(archive.id) + '/restore', {method: 'POST'});
                openImportPreview(await response.json(), 'Restore session');
            } catch (error) { showError(error); }
            finally { restore.disabled = false; }
        });
    }
}

function setSelection() {
    const control = el('select-notes');
    control.indeterminate = control.checked ? excludedNotes.size > 0 : selectedNotes.size > 0;
}

function params() {
    const query = new URLSearchParams();
    for (const id of ['q', 'url', 'tab', 'kind', 'from', 'to']) {
        const value = el(id).value.trim();
        if (!value || (id === 'kind' && view !== 'timeline') || (id === 'tab' && activeCheckpoint?.tab)) continue;
        query.set(id, ['from', 'to'].includes(id) ? new Date(value).valueOf() : value);
    }
    if (view === 'traffic') {
        if (el('source').value) query.set('source', el('source').value);
        if (el('match-traffic').checked) query.set('match', '1');
    }
    return query;
}

async function loadEvents(append = false) {
    const request = ++version;
    const query = params();
    if (activeCheckpoint) query.set('afterCheckpoint', activeCheckpoint.id);
    if (append && next) query.set(activeCheckpoint ? 'after' : 'before', next);
    const result = await get(path('/' + view + '?' + query));
    if (request !== version) return;
    const emptyText = [...query.keys()].some(key => !['afterCheckpoint', 'match'].includes(key)) ? 'No entries match these filters.'
        : activeCheckpoint ? 'No activity has synced after this checkpoint yet.'
        : ({timeline: 'No timeline entries yet.', traffic: 'No HTTP requests have synced for this session yet.',
            checkpoints: 'Save a note starting with * in Observatron to mark a checkpoint.',
            notes: 'Save a note in Observatron to review it here.'})[view];
    await renderEventResults(result, append, emptyText, Boolean(activeCheckpoint));
}

async function renderEventResults(result, append, emptyText, forward) {
    currentEvents = append ? [...currentEvents, ...result.events] : result.events;
    next = result.next;
    const detailFocus = eventDetail.contains(document.activeElement) ? document.activeElement : undefined;
    eventList.replaceChildren();
    el('empty').hidden = currentEvents.length > 0;
    el('empty').textContent = emptyText;
    el('more').hidden = !next;
    el('more').textContent = forward ? 'Load later events' : 'Load older events';
    for (const event of currentEvents) {
        const li = element(eventList, 'li');
        li.dataset.eventId = event.id;
        if (view === 'notes') {
            const checkbox = element(li, 'input');
            checkbox.type = 'checkbox';
            checkbox.setAttribute('aria-label', 'Include ' + event.title);
            checkbox.checked = el('select-notes').checked ? !excludedNotes.has(event.id) : selectedNotes.has(event.id);
            checkbox.addEventListener('change', () => {
                if (el('select-notes').checked) {
                    if (checkbox.checked) excludedNotes.delete(event.id);
                    else excludedNotes.add(event.id);
                } else {
                    if (checkbox.checked) selectedNotes.add(event.id);
                    else selectedNotes.delete(event.id);
                }
                setSelection();
            });
        }
        const button = element(li, 'button');
        button.type = 'button';
        button.setAttribute('aria-controls', eventDetail.id);
        button.setAttribute('aria-pressed', String(selectedEvent?.id === event.id));
        const label = isCheckpoint(event) ? 'Checkpoint' : labels[event.kind] || event.kind;
        element(button, 'small', [event.gap ? event.gap.timestampLabel + ' ' + moment(event.time) : moment(event.time),
            label, event.kind === 'request' && trafficSourceName(event), event.tab].filter(Boolean).join(' · '));
        element(button, 'strong', event.title);
        button.addEventListener('click', () => {
            eventList.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
            button.setAttribute('aria-pressed', 'true');
            inspect(event).catch(showError);
            if (compactEventLayout.matches) {
                const {top} = eventDetail.getBoundingClientRect();
                if (top < 0 || top > innerHeight - 48) eventDetail.scrollIntoView({block: 'start'});
            }
        });
    }
    positionEventDetail();
    if (detailFocus?.isConnected && document.activeElement !== detailFocus) detailFocus.focus({preventScroll: true});
    const fresh = currentEvents.find(event => event.id === selectedEvent?.id);
    if (fresh && (refreshSelectedNote || JSON.stringify(fresh) !== JSON.stringify(selectedEvent))) await inspect(fresh);
}

function positionEventDetail() {
    const row = compactEventLayout.matches && !eventDetail.hidden && selectedEvent
        ? [...eventList.children].find(item => item.dataset.eventId === selectedEvent.id)
        : undefined;
    const parent = row ?? eventLayout;
    if (eventDetail.parentElement !== parent) parent.append(eventDetail);
}

compactEventLayout.addEventListener('change', positionEventDetail);

async function selectView(value, checkpoint) {
    view = value;
    activeCheckpoint = checkpoint;
    version++;
    triageVersion++;
    selectedEvent = undefined;
    selectionVersion++;
    eventDetail.hidden = true;
    el('kind-filter').hidden = view !== 'timeline';
    el('traffic-source-filter').hidden = view !== 'traffic';
    el('traffic-match-control').hidden = view !== 'traffic';
    el('checkpoint-context').hidden = !checkpoint;
    el('tab-filter').hidden = Boolean(checkpoint?.tab);
    if (checkpoint) {
        el('checkpoint-title').textContent = 'Activity since ' + checkpoint.title;
        el('checkpoint-meta').textContent = [moment(checkpoint.time), checkpoint.tab || 'All tabs'].join(' · ');
    }
    const triage = view === 'triage';
    const savedQueryView = view === 'saved-queries';
    filters.hidden = triage || savedQueryView;
    el('session-events').hidden = triage || savedQueryView;
    el('triage-panel').hidden = !triage;
    el('saved-queries-panel').hidden = !savedQueryView;
    el('report-tools').hidden = view !== 'notes';
    for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    if (triage) await loadTriage();
    else if (savedQueryView) {
        clearSavedQueryResults();
        await Promise.all([loadSavedQueries(), loadQueryCheckpoints()]);
    }
    else await loadEvents();
}

const selectedSavedQuery = () => savedQueries.find(query => query.id === queryChoice.value);

function showSavedQueryStatus(message = '', error = false) {
    const status = el('saved-query-status-message');
    status.textContent = message;
    status.hidden = !message;
    status.toggleAttribute('data-error', error);
}

function clearSavedQueryResults() {
    savedQueryRun = undefined;
    if (view !== 'saved-queries') return;
    version++;
    selectionVersion++;
    selectedEvent = undefined;
    eventDetail.hidden = true;
    el('session-events').hidden = true;
    el('saved-query-result').hidden = true;
}

function updateSavedQueryScope() {
    const ranged = queryScope.value === 'range';
    const complete = queryStart.value && queryEnd.value;
    const ordered = complete && queryStart.selectedIndex < queryEnd.selectedIndex;
    el('saved-query-start-label').hidden = !ranged;
    el('saved-query-end-label').hidden = !ranged;
    el('run-query').disabled = !selectedSavedQuery() || (ranged && !ordered);
    let message = '';
    if (ranged) {
        if (queryStart.options.length < 3) message = 'Save at least two Checkpoint notes in this session to use a range.';
        else if (complete && !ordered) message = 'Choose an end checkpoint after the start checkpoint.';
        else if (ordered) {
            const tab = queryStart.selectedOptions[0].dataset.tab;
            message = tab && tab === queryEnd.selectedOptions[0].dataset.tab ? 'Activity on ' + tab : 'Activity across all tabs';
        }
    }
    el('saved-query-scope-help').textContent = message;
    el('saved-query-scope-help').hidden = !message;
}

async function loadQueryCheckpoints() {
    if (queryScope.value !== 'range') return;
    const query = new URLSearchParams({summary: '1', limit: 200});
    const checkpoints = [];
    let cursor;
    do {
        if (cursor) query.set('before', cursor);
        const result = await get(path('/checkpoints?' + query));
        checkpoints.push(...result.events);
        cursor = result.next;
    } while (cursor);
    checkpoints.reverse();
    for (const select of [queryStart, queryEnd]) {
        const selected = select.value;
        select.replaceChildren(new Option('Choose a checkpoint', ''), ...checkpoints.map(checkpoint => {
            const option = new Option([checkpoint.title, moment(checkpoint.time), checkpoint.tab].filter(Boolean).join(' · '), checkpoint.id);
            option.dataset.tab = checkpoint.tab || '';
            return option;
        }));
        if (checkpoints.some(checkpoint => checkpoint.id === selected)) select.value = selected;
    }
    updateSavedQueryScope();
}

function showSavedQueryEditor() {
    const query = selectedSavedQuery();
    const editor = el('saved-query-editor');
    editor.querySelector('summary').textContent = query ? 'Edit query' : 'Create a query';
    editor.open = !query;
    el('saved-query-name').value = query?.name ?? '';
    for (const field of savedQueryFields) el('saved-query-' + field).value = query?.filters[field] ?? '';
    updateSavedQueryHttpFields();
    el('delete-query').hidden = !query;
    showSavedQueryStatus();
    clearSavedQueryResults();
    updateSavedQueryScope();
}

function updateSavedQueryHttpFields() {
    const kind = el('saved-query-kind').value;
    for (const field of ['status', 'minBytes']) el('saved-query-' + field).disabled = Boolean(kind && kind !== 'request');
}

async function loadSavedQueries(preferred = queryChoice.value) {
    const {queries} = await get('saved-queries');
    renderSavedQueryChoices(queries, preferred);
}

function renderSavedQueryChoices(queries, preferred) {
    savedQueries = queries;
    queryChoice.replaceChildren(new Option('New query', ''), ...queries.map(query => new Option(query.name, query.id)));
    if (queries.some(query => query.id === preferred)) queryChoice.value = preferred;
    else if (queries.length) queryChoice.value = queries[0].id;
    showSavedQueryEditor();
}

async function loadSavedQueryResults(append = false) {
    const run = savedQueryRun;
    const request = ++version;
    const params = new URLSearchParams({revision: run.query.revision});
    if (run.start) {
        params.set('fromCheckpoint', run.start);
        params.set('toCheckpoint', run.end);
    }
    if (append && next) params.set(run.start ? 'after' : 'before', next);
    const result = await get(path('/saved-queries/' + run.query.id + '?' + params));
    if (request !== version) return;
    el('saved-query-result').textContent = run.query.name + ' · ' + (run.start ? 'Between checkpoints' : 'Whole session');
    el('saved-query-result').hidden = false;
    el('session-events').hidden = false;
    await renderEventResults(result, append, 'No captured activity matches this query.', Boolean(run.start));
}

function findingRow(list, group, label) {
    const details = element(element(list, 'li'), 'details');
    element(details, 'summary', group.title + ' · ' + count(group.count) + (group.count === 1 ? ' occurrence' : ' occurrences'));
    element(details, 'small', [label, group.resource, 'Last seen ' + moment(group.latest.time)].filter(Boolean).join(' · '));
    const entries = element(details, 'ol');
    const more = element(details, 'button', 'Load more occurrences');
    more.type = 'button';
    more.hidden = true;
    let nextOffset = 0;
    let started = false;
    async function load() {
        more.disabled = true;
        try {
            const query = new URLSearchParams({group: group.id, offset: nextOffset, limit: 20});
            const result = await get(path('/triage?' + query));
            for (const event of result.matches) {
                const link = element(element(entries, 'li'), 'a', [moment(event.time), event.title, event.tab].filter(Boolean).join(' · '));
                link.href = eventLink(sessionId, event.id);
            }
            nextOffset = result.next;
            more.hidden = nextOffset === null;
            started = true;
        } catch (error) {
            more.hidden = false;
            showError(error);
        } finally { more.disabled = false; }
    }
    details.addEventListener('toggle', () => { if (details.open && !started && !more.disabled) void load(); });
    more.addEventListener('click', load);
}

async function loadTriage(append = false) {
    const request = ++triageVersion;
    const query = new URLSearchParams({category: el('triage-category').value, q: el('triage-query').value});
    if (append && triageNext !== null) query.set('offset', triageNext);
    const result = await get(path('/triage?' + query));
    if (request !== triageVersion || view !== 'triage') return;
    const findings = el('triage-findings');
    if (!append) {
        findings.replaceChildren();
        const totals = el('triage-totals');
        totals.replaceChildren();
        for (const [category, label] of Object.entries(result.categories)) {
            const item = element(totals, 'div');
            element(item, 'dt', label);
            element(item, 'dd', count(result.totals[category] || 0));
        }
        const bugs = el('triage-bugs');
        bugs.replaceChildren();
        el('triage-no-bugs').hidden = result.bugs.length > 0;
        for (const bug of result.bugs) {
            const row = element(bugs, 'li');
            const link = element(row, 'a', bug.title);
            link.href = eventLink(sessionId, bug.id);
            if (bug.pageUrl) element(row, 'div', bug.pageUrl);
        }
    }
    for (const group of result.groups) findingRow(findings, group, result.categories[group.category]);
    triageExtended = append;
    triageNext = result.next;
    el('triage-more').hidden = triageNext === null;
    el('triage-empty').hidden = findings.childElementCount > 0;
}

function evidence(parent, event) {
    const {filename, error} = event.data;
    if (!event.ready) { element(parent, 'p', filename + ' · ' + (error || 'Upload pending')); return; }
    const url = '/api/v1/' + path('/attachments/' + encodeURIComponent(event.id));
    const link = element(parent, 'a', filename);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    if (/\.(png|jpe?g)$/i.test(filename)) {
        const img = element(parent, 'img');
        img.src = url;
        img.alt = filename;
    } else if (/\.webm$/i.test(filename)) {
        const video = element(parent, 'video');
        video.src = url;
        video.controls = true;
    }
}

function gapDuration(milliseconds) {
    if (milliseconds < 1000) return Math.round(milliseconds) + ' ms';
    const seconds = Math.round(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    return (minutes ? minutes + ' min ' : '') + (seconds % 60) + ' sec';
}

function renderCaptureGap(event) {
    const {gap = {}, data, time, tab} = event;
    const reason = data.detail === 'canceled_by_user' ? 'Chrome cancelled the debugger connection.' : data.detail;
    const rows = [[gap.timestampLabel ?? 'Recorded at', moment(time)], ['Tab', tab], ['Reason', reason]];
    if (gap.resumedAt !== undefined) {
        rows.push(['Capture resumed at', moment(gap.resumedAt)], ['Duration', gapDuration(gap.durationMs)]);
    } else {
        rows.push(['Duration', 'Unknown']);
        if (gap.sameTab) rows.push(['Next captured request on this tab', `${moment(gap.nextTrafficAt)} (${gapDuration(gap.elapsedMs)} later)`]);
        else if (gap.nextTrafficAt !== undefined) {
            rows.push(['Next captured proxy request', `${moment(gap.nextTrafficAt)} (${gapDuration(gap.nextTrafficAt - time)} later)`]);
        }
        if (gap.sessionEndedAt !== undefined) {
            rows.push(['Capture recovery', 'No further Chrome traffic recorded on this tab'],
                ['Session finished at', `${moment(gap.sessionEndedAt)} (${gapDuration(gap.elapsedMs)} after the gap started)`]);
        }
    }
    const facts = element(eventDetail, 'dl');
    for (const [label, value] of rows) {
        if (!value) continue;
        element(facts, 'dt', label);
        element(facts, 'dd', value);
    }
}

async function inspect(event) {
    const openingDifferentEvent = selectedEvent?.id !== event.id;
    selectedEvent = event;
    refreshSelectedNote = false;
    const request = ++selectionVersion;
    eventDetail.hidden = false;
    positionEventDetail();
    eventDetail.replaceChildren();
    if (openingDifferentEvent) eventDetail.scrollTop = 0;
    element(eventDetail, 'h3', event.title);
    if (event.kind === 'capture-gap') { renderCaptureGap(event); return; }
    element(eventDetail, 'small', moment(event.time) + (event.tab ? ' · ' + event.tab : ''));
    if (event.kind === 'attachment') { evidence(eventDetail, event); return; }
    if (event.kind === 'request') {
        const data = event.data;
        const facts = element(eventDetail, 'dl');
        for (const [label, value] of [['Capture source', trafficSourceName(event)], ['Method', data.method], ['URL', data.url], ['Status', data.status],
            ['Timing', data.duration === undefined ? undefined : data.duration + ' ms'],
            ['Transferred', Number.isFinite(data.encodedBytes) ? count(data.encodedBytes) + ' bytes' : undefined],
            ['Result', data.result], ['Page', data.pageUrl]]) {
            if (value === undefined) continue;
            element(facts, 'dt', label);
            element(facts, 'dd', value);
        }
        if (event.match) {
            element(eventDetail, 'p', 'Matched by method, URL and timing · ' + event.match.differenceMs + ' ms apart');
            const links = element(eventDetail, 'ul');
            for (const [label, id] of [['Open Observatron capture', event.match.chromeId], ['Open mitmproxy capture', event.match.proxyId]]) {
                const link = element(element(links, 'li'), 'a', label);
                link.href = eventLink(sessionId, id);
            }
        }
        for (const [label, headers, body] of [['Request', data.requestHeaders, data.requestBody], ['Response', data.responseHeaders, data.responseBody]]) {
            const section = element(eventDetail, 'details');
            section.open = true;
            element(section, 'summary', label + (body ? ' · ' + body.state : ''));
            if (headers && Object.keys(headers).length) element(section, 'pre', JSON.stringify(headers, null, 2));
            if (body?.text) element(section, 'pre', body.text);
        }
        return;
    }
    if (event.kind === 'action' && event.data.drag) {
        const {drag, selectors, pageUrl, frameUrl} = event.data;
        const describe = (chain, point) => [chain?.join(' → '), point && point.x + ', ' + point.y + ' px'].filter(Boolean).join(' · ');
        const facts = element(eventDetail, 'dl');
        for (const [label, value] of [['Page', pageUrl], ['Frame', frameUrl], ['From', describe(selectors, drag.start)],
            [drag.cancelled ? 'Cancelled at' : 'To', describe(drag.targetSelectors, drag.end)]]) {
            if (!value) continue;
            element(facts, 'dt', label);
            element(facts, 'dd', value);
        }
        return;
    }
    if (event.kind === 'action' && ['input', 'input-change'].includes(event.data.kind)) {
        const {kind, pageUrl, frameUrl, selectors, input} = event.data;
        const facts = element(eventDetail, 'dl');
        for (const [label, value] of [['Page', pageUrl], ['Frame', frameUrl], ['Locator', selectors?.join(' → ')]]) {
            if (!value) continue;
            element(facts, 'dt', label);
            element(facts, 'dd', value);
        }
        if (kind === 'input') element(eventDetail, 'p', 'An edit occurred. This event records the field and time.');
        else if (input?.state === 'retained') {
            element(eventDetail, 'h4', 'Final value' + (input.truncated ? ' (truncated)' : ''));
            element(eventDetail, 'pre', JSON.stringify(input.value, null, 2));
        } else {
            element(eventDetail, 'p', input?.state === 'omitted'
                ? 'Observatron omitted the value for this sensitive field.'
                : 'Input value capture was turned off in Observatron Options.');
        }
        return;
    }
    element(eventDetail, 'pre', event.kind === 'note' ? event.data.text : JSON.stringify(event.data, null, 2));
    if (event.kind !== 'note') return;
    if (isCheckpoint(event) && activeCheckpoint?.id !== event.id) {
        const activity = element(eventDetail, 'button', 'Show activity since this note');
        activity.type = 'button';
        activity.addEventListener('click', () => {
            filters.reset();
            selectView('timeline', event).catch(showError);
            el('checkpoint-title').focus();
        });
    }
    if (event.data.closingNote) element(eventDetail, 'p', 'Closing note · ' + event.data.closingNote);
    if (event.data.recentActivity?.events?.length) {
        const activity = element(eventDetail, 'details');
        element(activity, 'summary', 'Recent activity (' + event.data.recentActivity.events.length + ')');
        element(activity, 'pre', JSON.stringify(event.data.recentActivity.events, null, 2));
    }
    const names = [...new Set([...(event.data.screenshots || []), ...(event.data.recordings || []), ...(event.data.pages || [])])];
    const around = new URLSearchParams({tab: event.tab ?? '', from: event.time - 30000, to: event.time + 30000, limit: 20});
    const [assets, neighbours] = await Promise.all([
        Promise.all(names.map(name => get(path('/timeline?' + new URLSearchParams({kind: 'attachment', q: name}))))),
        event.tab ? get(path('/timeline?' + around)) : {events: []}
    ]);
    if (request !== selectionVersion) return;
    if (names.length) element(eventDetail, 'h3', 'Evidence');
    names.forEach((name, i) => {
        const asset = assets[i].events.find(item => item.data.filename === name);
        if (!asset || (!asset.ready && !asset.data.error)) refreshSelectedNote = true;
        if (asset) evidence(eventDetail, asset);
        else element(eventDetail, 'p', name + ' · Attachment not received');
    });
    const nearby = neighbours.events.filter(item => item.id !== event.id);
    if (nearby.length) {
        element(eventDetail, 'h3', 'Nearby events');
        const list = element(eventDetail, 'ul');
        for (const item of nearby) {
            const button = element(element(list, 'li'), 'button', item.title);
            button.type = 'button';
            button.addEventListener('click', () => inspect(item).catch(showError));
        }
    }
}

function setPairingStatus(message) {
    pairingStatus.textContent = message;
    pairingStatus.hidden = !message;
}

for (const button of document.querySelectorAll('[data-pairing]')) button.addEventListener('click', () => {
    el('pairing-address').textContent = location.origin;
    showKey.hidden = false;
    showKey.textContent = pairingReady ? 'Show pairing key' : 'Generate pairing key';
    el('pairing-result').hidden = true;
    setPairingStatus('');
    pairingDialog.showModal();
});
pairingDialog.addEventListener('close', () => { pairingKey.value = ''; });
showKey.addEventListener('click', async () => {
    showKey.disabled = true;
    try {
        const response = await api('pairing', {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({generate: !pairingReady})});
        const {key} = await response.json();
        pairingReady = true;
        if (!pairingDialog.open) return;
        pairingKey.value = key;
        el('pairing-result').hidden = false;
        showKey.hidden = true;
        el('copy-key').focus();
    } catch (error) { setPairingStatus(error.message); }
    finally { showKey.disabled = false; }
});
el('copy-key').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(pairingKey.value);
        setPairingStatus('Pairing key copied.');
    } catch {
        pairingKey.select();
        setPairingStatus('Copy the selected key.');
    }
});
const mcpDialog = el('mcp-dialog');
const mcpKey = el('mcp-key');
const mcpShowKey = el('mcp-show-key');
const mcpStatus = el('mcp-status');
const mcpKeyType = el('mcp-key-type');
const mcpTools = el('mcp-tools');
const mcpToolsStatus = el('mcp-tools-status');
let mcpSelection = 0;
let mcpToolsLoading = false;

async function loadMcpTools() {
    if (mcpToolsLoading) return;
    mcpToolsLoading = true;
    mcpToolsStatus.hidden = false;
    mcpToolsStatus.textContent = 'Loading available tools…';
    try {
        const catalog = await get('mcp-tools');
        for (const access of ['read', 'write']) {
            const list = el(`mcp-${access}-tools`);
            list.replaceChildren();
            for (const {name, description} of catalog[access]) {
                const item = element(list, 'li');
                element(item, 'code', name);
                element(item, 'span', description);
            }
        }
        mcpTools.hidden = false;
        mcpToolsStatus.hidden = true;
    } catch (error) {
        mcpToolsStatus.textContent = `Could not load the available tools. ${error.message}`;
    } finally {
        mcpToolsLoading = false;
    }
}

function resetMcpKey() {
    mcpSelection++;
    const write = mcpKeyType.value === 'write';
    mcpKey.value = '';
    el('mcp-key-result').hidden = true;
    el('mcp-write-info').hidden = !write;
    el('mcp-key-label').textContent = write ? 'Read and write key' : 'Read-only key';
    mcpShowKey.textContent = write ? 'Show write key' : 'Show read-only key';
    mcpShowKey.hidden = false;
    mcpShowKey.disabled = false;
    mcpStatus.textContent = '';
}
mcpKeyType.addEventListener('change', resetMcpKey);
el('mcp-access').addEventListener('click', () => {
    el('mcp-address').textContent = location.origin + '/mcp';
    mcpKeyType.value = 'read';
    resetMcpKey();
    mcpDialog.showModal();
    void loadMcpTools();
});
mcpDialog.addEventListener('close', resetMcpKey);
mcpShowKey.addEventListener('click', async () => {
    mcpShowKey.disabled = true;
    const selection = mcpSelection;
    const path = mcpKeyType.value === 'write' ? 'mcp-write-access' : 'mcp-access';
    try {
        const {url, key} = await (await api(path, {method: 'POST'})).json();
        if (!mcpDialog.open || selection !== mcpSelection) return;
        el('mcp-address').textContent = url;
        mcpKey.value = key;
        el('mcp-key-result').hidden = false;
        mcpShowKey.hidden = true;
        mcpStatus.textContent = '';
        el('mcp-copy-key').focus();
    } catch (error) { if (selection === mcpSelection) mcpStatus.textContent = error.message; }
    finally { if (selection === mcpSelection) mcpShowKey.disabled = false; }
});
el('mcp-copy-key').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(mcpKey.value);
        mcpStatus.textContent = 'MCP key copied.';
    } catch {
        mcpKey.select();
        mcpStatus.textContent = 'Copy the selected key.';
    }
});
el('refresh').addEventListener('click', refresh);
el('search-more').addEventListener('click', event => {
    const button = event.currentTarget;
    button.disabled = true;
    loadSearch(true).catch(showError).finally(() => { button.disabled = false; });
});
el('compare-form').addEventListener('change', updateCompareSubmit);
el('compare-category').addEventListener('change', () => { if (activeComparison) renderComparisonFindings(activeComparison); });
for (const button of views) button.addEventListener('click', () => selectView(button.dataset.view).catch(showError));
filters.addEventListener('submit', event => { event.preventDefault(); loadEvents().catch(showError); });
el('match-traffic').addEventListener('change', () => {
    selectedEvent = undefined;
    selectionVersion++;
    eventDetail.hidden = true;
    loadEvents().catch(showError);
});
el('more').addEventListener('click', () => {
    if (view === 'saved-queries') loadSavedQueryResults(true).catch(error => showSavedQueryStatus(error.message, true));
    else loadEvents(true).catch(showError);
});
queryChoice.addEventListener('change', showSavedQueryEditor);
el('saved-query-kind').addEventListener('change', updateSavedQueryHttpFields);
el('saved-query-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = el('save-query');
    const query = selectedSavedQuery();
    const definition = {name: el('saved-query-name').value, filters: {}, revision: query?.revision};
    for (const field of savedQueryFields) {
        const control = el('saved-query-' + field);
        if (!control.disabled && control.value.trim()) {
            definition.filters[field] = field === 'minBytes' ? control.valueAsNumber : control.value.trim();
        }
    }
    button.disabled = true;
    showSavedQueryStatus();
    try {
        const response = await api(query ? 'saved-queries/' + query.id : 'saved-queries', {
            method: query ? 'PUT' : 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(definition)
        });
        const saved = await response.json();
        const queries = [...savedQueries.filter(item => item.id !== saved.id), saved];
        queries.sort((a, b) => a.name.localeCompare(b.name));
        renderSavedQueryChoices(queries, saved.id);
        showSavedQueryStatus('Saved ' + saved.name + '.');
    } catch (error) { showSavedQueryStatus(error.message, true); }
    finally { button.disabled = false; }
});
el('delete-query').addEventListener('click', async event => {
    const query = selectedSavedQuery();
    if (!query || !confirm('Delete the saved query “' + query.name + '”?')) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
        await api('saved-queries/' + query.id + '?' + new URLSearchParams({revision: query.revision}), {method: 'DELETE'});
        renderSavedQueryChoices(savedQueries.filter(item => item.id !== query.id));
        showSavedQueryStatus('Query deleted.');
    } catch (error) { showSavedQueryStatus(error.message, true); }
    finally { button.disabled = false; }
});
for (const control of [queryScope, queryStart, queryEnd]) control.addEventListener('change', () => {
    clearSavedQueryResults();
    showSavedQueryStatus();
    updateSavedQueryScope();
    if (control === queryScope) loadQueryCheckpoints().catch(error => showSavedQueryStatus(error.message, true));
});
el('run-query-form').addEventListener('submit', event => {
    event.preventDefault();
    if (el('run-query').disabled) return;
    const query = selectedSavedQuery();
    clearSavedQueryResults();
    showSavedQueryStatus();
    savedQueryRun = queryScope.value === 'range' ? {query, start: queryStart.value, end: queryEnd.value} : {query};
    loadSavedQueryResults().catch(error => showSavedQueryStatus(error.message, true));
});
el('view-checkpoint-note').addEventListener('click', () => inspect(activeCheckpoint).catch(showError));
el('clear-checkpoint').addEventListener('click', () => {
    filters.reset();
    selectView('timeline').catch(showError);
    views.find(button => button.dataset.view === 'timeline').focus();
});
el('triage-filters').addEventListener('submit', event => {
    event.preventDefault();
    loadTriage().catch(showError);
});
el('triage-more').addEventListener('click', () => loadTriage(true).catch(showError));
el('sync-gaps').addEventListener('click', () => {
    filters.reset();
    el('kind').value = 'capture-gap';
    selectView('timeline').catch(showError);
});
el('select-notes').addEventListener('change', () => {
    selectedNotes.clear();
    excludedNotes.clear();
    setSelection();
    loadEvents().catch(showError);
});
el('stop-session').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    showError();
    try {
        await api(path('/end'), {method: 'POST'});
        await loadSession();
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
});
el('delete').addEventListener('click', async () => {
    if (!confirm('Delete this completed session and its server evidence?')) return;
    try {
        await api(path(''), {method: 'DELETE'});
        location.assign('/sessions');
    } catch (error) { showError(error); }
});
el('archive').addEventListener('click', async event => {
    if (!confirm('Save a full session ZIP and move this session out of the live archive?')) return;
    const button = event.currentTarget;
    button.disabled = true;
    button.setAttribute('data-busy', '');
    try {
        await api(path('/archive'), {method: 'POST'});
        location.assign('/archives');
    } catch (error) { showError(error); }
    finally {
        button.removeAttribute('data-busy');
        button.disabled = Boolean(button.title);
    }
});
el('import-session').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    const file = el('session-zip').files[0];
    if (!file) return;
    button.disabled = true;
    showError();
    try {
        const response = await api('imports', {method: 'POST', headers: {'Content-Type': 'application/zip'}, body: file});
        openImportPreview(await response.json(), 'Import session');
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
});
importCopy.addEventListener('change', () => { importButton.disabled = !importCopy.checked; });
importPreview.addEventListener('close', () => {
    if (importToken) void api('imports/' + importToken, {method: 'DELETE'}).catch(showError);
    importToken = undefined;
});
importPreview.addEventListener('cancel', event => {
    if (importPreview.querySelector('[type="submit"]').disabled) event.preventDefault();
});
importButton.addEventListener('click', async () => {
    const cancel = importPreview.querySelector('[type="submit"]');
    importButton.disabled = cancel.disabled = true;
    showImportError();
    try {
        const response = await api('imports/' + importToken, {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({asCopy: importCopy.checked})});
        const {sessionId: imported} = await response.json();
        importToken = undefined;
        importPreview.close();
        location.assign('/session/' + imported);
    } catch (error) {
        if (error.status === 409) el('import-copy-setting').hidden = false;
        showImportError(error.message);
    } finally {
        cancel.disabled = false;
        importButton.disabled = !el('import-copy-setting').hidden && !importCopy.checked;
    }
});
for (const button of document.querySelectorAll('[data-export]')) button.addEventListener('click', async () => {
    button.disabled = true;
    try {
        const response = await api(path('/export'), {method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({format: button.dataset.export, notes: [...selectedNotes], excluded: [...excludedNotes],
                all: el('select-notes').checked})});
        const link = document.createElement('a');
        link.href = URL.createObjectURL(await response.blob());
        link.download = 'observatron-report.zip';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
});
async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
        if (sessionId) {
            await loadSession();
            if (view === 'triage') {
                if (!triageExtended && !document.querySelector('#triage-findings details[open]')) await loadTriage();
            } else if (view !== 'saved-queries' && currentEvents.length <= 50) await loadEvents();
            if (requestedEvent) {
                const id = requestedEvent;
                requestedEvent = undefined;
                try { await inspect(await get(path('/events/' + encodeURIComponent(id)))); }
                catch (error) { showError(error); return; }
            }
        } else if (archivesPage) await loadArchives();
        else if (searchPage) await loadSearch();
        else if (comparePage) await loadComparison();
        else await loadSessions();
        showError();
    } catch (error) {
        if ([404, 410].includes(error.status)) detail.hidden = true;
        showError(error);
    }
    finally { refreshing = false; }
}
void refresh();
if (!searchPage && !comparePage) setInterval(refresh, 4000);
