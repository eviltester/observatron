'use strict';

const reportPanel = document.getElementById('report-panel');
const reportSession = document.getElementById('report-session');
const reportSettings = document.getElementById('report-settings');
const reportOutcome = document.getElementById('report-outcome');
const reportNoteList = document.getElementById('report-note-list');
const reportSelectNotes = document.getElementById('report-select-notes');
const reportPreview = document.getElementById('report-preview');
const reportDownloadStatus = document.getElementById('report-download-status');
const authorizeReportFolder = document.getElementById('authorize-report-screenshot-folder');
const changeReportFolder = document.getElementById('change-report-screenshot-folder');
const reportScreenshotStatus = document.getElementById('report-screenshot-status');
const reportDrafts = new Map();
const reportImagePattern = /\.(png|jpe?g|webp|gif|bmp)$/i;
const reportFolderAccess = {mode: 'read'};
let reportFolder;
let reportFolderReady;
let reportFolderWarning = '';
let connectingReportFolder = false;
let reportScreenshotRequest;

function updateReportView() {
    if (reportPanel.hidden) return;
    const previous = reportSession.value;
    const sessions = knownSessions.slice().reverse();
    reportSession.replaceChildren(...sessions.map((session, index) =>
        new Option(`${session.name} · ${session.startDate}${index === 0 ? ' · Active' : ''}`, session.id)));
    const savedIds = new Set(sessions.map(session => session.id));
    if (allNotes.some(note => !savedIds.has(note.sessionId))) {
        reportSession.add(new Option('Notes without a saved session', ''));
    }
    if ([...reportSession.options].some(option => option.value === previous) && reportDrafts.has(previous)) {
        reportSession.value = previous;
    }
    reportSession.disabled = reportSession.options.length === 0;
    reportSettings.hidden = reportSession.disabled;
    document.getElementById('report-empty').hidden = !reportSession.disabled;
    if (reportSession.disabled) {
        clearReportScreenshots();
        reportPreview.replaceChildren();
    } else loadReportDraft();
}

function selectedReportSession() {
    return knownSessions.find(session => session.id === reportSession.value);
}

function reportNotes() {
    const savedIds = new Set(knownSessions.map(session => session.id));
    return allNotes.filter(note => (savedIds.has(note.sessionId) ? note.sessionId : '') === reportSession.value)
        .sort(compareReportNotes);
}

function compareReportNotes(a, b) {
    const isOpenFinding = note => note.status === 'open' && isClosableNoteType(note.type);
    return Number(isOpenFinding(b)) - Number(isOpenFinding(a)) ||
        new Date(a.observedAt ?? a.timestamp) - new Date(b.observedAt ?? b.timestamp);
}

function reportDraft() {
    if (!reportDrafts.has(reportSession.value)) reportDrafts.set(reportSession.value, {excluded: new Set(), outcome: ''});
    return reportDrafts.get(reportSession.value);
}

function reportNoteLabel(note) {
    const type = note.type.replace(/\[\]$/, '');
    const label = Object.hasOwn(noteTypeLabels, type) ? noteTypeLabels[type] : type;
    return isClosableNoteType(note.type) ? `${label} · ${note.status === 'open' ? 'Open' : 'Closed'}` : label;
}

function loadReportDraft() {
    const draft = reportDraft();
    const notes = reportNotes();
    reportOutcome.value = draft.outcome;
    reportDownloadStatus.textContent = '';
    reportNoteList.replaceChildren(...notes.map(note => {
        const row = document.createElement('li');
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !draft.excluded.has(note.id);
        input.addEventListener('change', () => {
            if (input.checked) draft.excluded.delete(note.id);
            else draft.excluded.add(note.id);
            previewSessionReport();
        });
        const title = document.createElement('span');
        title.textContent = `${reportNoteLabel(note)} · ${notePreview(note.text)}`;
        label.append(input, title);
        row.append(label);
        return row;
    }));
    document.getElementById('report-note-picker').hidden = !notes.length;
    previewSessionReport();
}

function previewSessionReport() {
    const notes = reportNotes();
    const draft = reportDraft();
    const included = notes.filter(note => !draft.excluded.has(note.id));
    reportSelectNotes.checked = notes.length > 0 && included.length === notes.length;
    reportSelectNotes.indeterminate = included.length > 0 && included.length < notes.length;
    document.getElementById('report-selection-count').textContent = `Notes in report (${included.length} of ${notes.length})`;
    const session = selectedReportSession();
    const report = buildSessionReport(session, included, draft.outcome);
    const screenshots = [...new Set(report.findings.flatMap(finding => finding.screenshots.filter(path => reportImagePattern.test(path))))];
    const key = JSON.stringify([session?.id, screenshots, sessionOptions.filepath, sessionOptions.folderStructure]);
    if (reportScreenshotRequest?.key !== key) {
        clearReportScreenshots();
        reportScreenshotRequest = {key, urls: new Map()};
        void loadReportScreenshots(reportScreenshotRequest, screenshots, session);
    }
    reportPreview.replaceChildren(renderReportArticle(report, {linkNotes: true}));
}

function buildSessionReport(session, notes, outcome) {
    const pages = [...new Set(notes.map(storedNotePageUrl).filter(Boolean))];
    const counts = new Map();
    const findings = notes.map(note => {
        const {findingSource} = noteMetadata(note);
        if (findingSource) {
            const label = findingSourceLabels[findingSource];
            counts.set(label, (counts.get(label) ?? 0) + 1);
        }
        return {
            noteId: note.id,
            label: reportNoteLabel(note), text: note.text,
            fields: [['Saved at', note.timestamp], ...noteMetadataFields(note)].filter(([, value]) => value),
            urls: [['Page', storedNotePageUrl(note)], ['Resource', noteUrl(note.resourceUrl)]].filter(([, url]) => url),
            closingNote: note.closingNote, recentActivity: note.recentActivity,
            screenshots: reportEvidencePaths(note.screenshots),
            recordings: reportEvidencePaths(note.recordings),
            pages: reportEvidencePaths(note.pages)
        };
    });
    return {
        title: session ? `Session report · ${session.name}` : 'Report · Notes without a saved session',
        details: [session?.startedAt && `Started at: ${session.startedAt}`, ...sessionEnvironmentLines(session)].filter(Boolean),
        charter: session?.charter, pages, counts, findings, outcome: outcome.trim()
    };
}

function reportEvidencePaths(items) {
    return Array.isArray(items) ? items.filter(path => typeof path === 'string' && path.trim()) : [];
}

function renderReportArticle(report, {folder, linkNotes = false} = {}) {
    const article = document.createElement('article');
    article.className = 'session-report';
    function append(parent, tag, text, className) {
        const element = document.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        parent.append(element);
        return element;
    }
    function section(title) {
        const content = append(article, 'section');
        append(content, 'h2', title);
        return content;
    }
    function link(parent, label, url) {
        if (url) append(parent, 'a', label).href = url;
        else parent.append(label);
    }
    append(article, 'h1', report.title);
    if (report.details.length) {
        const details = append(article, 'div', '', 'report-fields');
        for (const line of report.details) append(details, 'div', line);
    }
    if (report.charter) append(section('Charter'), 'p', report.charter, 'report-prose');
    if (report.outcome) append(section('Outcome'), 'p', report.outcome, 'report-prose');
    if (report.pages.length) {
        const list = append(section('Pages referenced'), 'ul');
        for (const url of report.pages) link(append(list, 'li'), url, reportWebUrl(url));
    }
    if (report.counts.size) {
        const list = append(section('Finding notes by check'), 'ul');
        for (const [label, count] of report.counts) append(list, 'li', `${label} · ${count}`);
    }
    const notes = section(`Notes (${report.findings.length})`);
    if (!report.findings.length) append(notes, 'p', 'No notes selected.');
    for (const finding of report.findings) {
        const entry = append(notes, 'div', '', 'report-finding');
        append(entry, 'h3', finding.label);
        append(entry, 'p', finding.text, 'report-prose');
        if (finding.fields.length) {
            const fields = append(entry, 'div', '', 'report-fields');
            for (const [label, value] of finding.fields) {
                const row = append(fields, 'div', `${label}: `);
                const isNoteDate = label === 'Saved at' || label === 'Observed at';
                row.append(linkNotes && isNoteDate && finding.noteId != null ? savedNoteLink(finding.noteId, value) : value);
            }
        }
        for (const [label, url] of finding.urls) {
            link(append(entry, 'div', `${label}: `), url, reportWebUrl(url));
        }
        if (finding.closingNote) append(entry, 'p', `Closing note: ${finding.closingNote}`, 'report-prose');
        const activity = renderRecentActivity(finding.recentActivity);
        if (activity) {
            activity.open = folder !== undefined;
            entry.append(activity);
        }
        for (const path of finding.screenshots) {
            const filename = reportPathParts(path).at(-1) || path;
            const url = folder === undefined ? reportScreenshotRequest?.urls.get(path) : reportEvidenceLink(path, folder);
            if (url && reportImagePattern.test(filename)) {
                const figure = append(entry, 'figure', '', 'report-screenshot');
                const anchor = append(figure, 'a');
                anchor.href = url;
                anchor.target = '_blank';
                anchor.rel = 'noopener noreferrer';
                const image = append(anchor, 'img');
                image.alt = filename;
                image.loading = 'lazy';
                image.src = url;
                append(figure, 'figcaption', filename);
            } else {
                link(append(entry, 'div'), filename, url);
            }
        }
        const otherEvidence = [...finding.recordings, ...finding.pages];
        if (otherEvidence.length) {
            const list = append(entry, 'ul');
            for (const path of otherEvidence) {
                link(append(list, 'li'), reportPathParts(path).at(-1) ?? path,
                    folder === undefined ? undefined : reportEvidenceLink(path, folder));
            }
        }
    }
    return article;
}

function reportWebUrl(url) {
    return /^https?:\/\//i.test(url) ? url : undefined;
}

function reportPathParts(path) {
    return path.replaceAll('\\', '/').split('/');
}

function reportEvidenceParts(path) {
    const parts = reportPathParts(path);
    if (parts.some(part => !part || part === '..' || part === '.' || part.includes(':'))) return undefined;
    return parts;
}

function reportEvidenceLink(path, folder) {
    const parts = reportEvidenceParts(path);
    if (!parts) return undefined;
    const base = reportPathParts(folder).filter(Boolean);
    if (parts.length === 1) return `./${encodeURIComponent(parts[0])}`;
    let common = 0;
    while (common < base.length && common < parts.length - 1 && base[common] === parts[common]) common++;
    const prefix = common === base.length ? './' : '../'.repeat(base.length - common);
    return prefix + parts.slice(common).map(encodeURIComponent).join('/');
}

function readOrSaveReportFolder(folder) {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open('observatron-report', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('settings');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const database = open.result;
            try {
                const transaction = database.transaction('settings', folder ? 'readwrite' : 'readonly');
                transaction.onabort = () => {
                    database.close();
                    reject(transaction.error);
                };
                const store = transaction.objectStore('settings');
                const request = folder ? store.put(folder, 'screenshot-folder') : store.get('screenshot-folder');
                transaction.oncomplete = () => {
                    database.close();
                    resolve(request.result);
                };
            } catch (error) {
                database.close();
                reject(error);
            }
        };
    });
}

function clearReportScreenshots() {
    for (const url of reportScreenshotRequest?.urls.values() ?? []) URL.revokeObjectURL(url);
    reportScreenshotRequest = undefined;
}

async function readReportScreenshot(folder, path, session, options) {
    const parts = reportEvidenceParts(path);
    if (!parts) return undefined;
    const filename = parts.at(-1);
    const root = reportPathParts(options.filepath).filter(Boolean);
    const paths = [];
    const folderName = folder.name.toLowerCase();
    if (root.at(-1)?.toLowerCase() === folderName && root.length < parts.length &&
        root.every((part, index) => parts[index].toLowerCase() === part.toLowerCase())) {
        paths.push(parts.slice(root.length));
    }
    const rootIndex = parts.slice(0, -1).findIndex(part => part.toLowerCase() === folderName);
    if (rootIndex >= 0) paths.push(parts.slice(rootIndex + 1));
    if (parts.length === 1 && session) {
        const sessionFolder = getSessionFolder('', session.name, options.folderStructure, session.startDate);
        const sessionParts = reportEvidenceParts(sessionFolder + filename);
        if (sessionParts) paths.push(sessionParts);
    }
    paths.push(parts);
    for (const relative of new Map(paths.map(candidate => [candidate.join('/'), candidate])).values()) {
        try {
            let directory = folder;
            for (const name of relative.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
            return await (await directory.getFileHandle(filename)).getFile();
        } catch (error) {
            if (error.name !== 'NotFoundError' && error.name !== 'TypeMismatchError') throw error;
        }
    }
    return undefined;
}

function showReportFolderState(granted, message = '') {
    authorizeReportFolder.hidden = granted;
    authorizeReportFolder.disabled = connectingReportFolder || typeof window.showDirectoryPicker !== 'function';
    authorizeReportFolder.textContent = reportFolder ? 'Reconnect Screenshot Folder' : 'Authorize Screenshot Folder';
    changeReportFolder.hidden = !reportFolder;
    reportScreenshotStatus.textContent = reportFolderWarning || message;
}

async function loadReportScreenshots(request, screenshots, session) {
    const options = sessionOptions;
    if (!reportFolderReady) {
        reportFolderReady = readOrSaveReportFolder().then(folder => { reportFolder = folder; }).catch(() => {
            reportFolderWarning = 'Could not restore the screenshot folder.';
        });
    }
    try {
        await reportFolderReady;
        if (request !== reportScreenshotRequest) return;
        const folder = reportFolder;
        const granted = folder && await folder.queryPermission(reportFolderAccess) === 'granted';
        if (request !== reportScreenshotRequest) return;
        if (!granted) {
            showReportFolderState(false, typeof window.showDirectoryPicker === 'function' ? '' : 'Folder access is unavailable in this browser.');
            return;
        }
        showReportFolderState(true, screenshots.length ? 'Loading screenshots…' : `Using ${folder.name}`);
        if (!screenshots.length) return;
        const results = await Promise.allSettled(screenshots.map(path => readReportScreenshot(folder, path, session, options)));
        if (request !== reportScreenshotRequest) return;
        if (results.some(result => result.status === 'rejected' && result.reason?.name === 'NotAllowedError')) {
            showReportFolderState(false, 'Reconnect the folder to load screenshots.');
            return;
        }
        for (const [index, result] of results.entries()) {
            if (result.status === 'fulfilled' && result.value) request.urls.set(screenshots[index], URL.createObjectURL(result.value));
        }
        showReportFolderState(true, `${request.urls.size} of ${screenshots.length} screenshots loaded from ${folder.name}`);
        if (!reportPanel.hidden) previewSessionReport();
    } catch (error) {
        if (request === reportScreenshotRequest) showReportFolderState(false, `Could not load screenshots. ${error.message}`);
    }
}

async function connectReportFolder(changeFolder) {
    if (connectingReportFolder) return;
    connectingReportFolder = true;
    reportFolderWarning = '';
    authorizeReportFolder.disabled = true;
    changeReportFolder.disabled = true;
    try {
        if (reportFolder && !changeFolder) {
            if (await reportFolder.requestPermission(reportFolderAccess) !== 'granted') {
                reportFolderWarning = 'Read access to the screenshot folder was declined.';
            }
        } else {
            reportFolder = await window.showDirectoryPicker({...reportFolderAccess, id: 'observatron-screenshots', startIn: 'downloads'});
            try {
                await readOrSaveReportFolder(reportFolder);
            } catch {
                reportFolderWarning = 'Folder access is available until the panel closes. The folder could not be remembered.';
            }
        }
    } catch (error) {
        if (error.name !== 'AbortError') reportFolderWarning = `Could not open the screenshot folder. ${error.message}`;
    } finally {
        connectingReportFolder = false;
        changeReportFolder.disabled = false;
        clearReportScreenshots();
        if (!reportPanel.hidden && !reportSession.disabled) previewSessionReport();
    }
}

function reportMarkdown(report, folder) {
    const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replace(/[\\`*_[\]~|]/g, '\\$&').replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/gm, '$1\\$2');
    const link = (text, url) => url
        ? `[${escape(text)}](<${url.replaceAll('&', '&amp;').replaceAll('<', '%3C').replaceAll('>', '%3E')}>)`
        : escape(text);
    const lines = [`# ${escape(report.title)}`, ''];
    if (report.details.length) lines.push(...report.details.map(line => `- ${escape(line)}`), '');
    if (report.charter) lines.push('## Charter', '', escape(report.charter), '');
    if (report.outcome) lines.push('## Outcome', '', escape(report.outcome), '');
    if (report.pages.length) {
        lines.push('## Pages referenced', '', ...report.pages.map(url => `- ${link(url, reportWebUrl(url))}`), '');
    }
    if (report.counts.size) {
        lines.push('## Finding notes by check', '', ...[...report.counts].map(([label, count]) => `- ${label} · ${count}`), '');
    }
    lines.push(`## Notes (${report.findings.length})`, '');
    if (!report.findings.length) lines.push('No notes selected.', '');
    for (const finding of report.findings) {
        lines.push(`### ${escape(finding.label)}`, '', escape(finding.text), '');
        const fields = [
            ...finding.fields.map(([label, value]) => escape(`${label}: ${value}`)),
            ...finding.urls.map(([label, url]) => `${label}: ${link(url, reportWebUrl(url))}`)
        ];
        if (fields.length) lines.push(...fields.map(line => `- ${line}`), '');
        if (finding.closingNote) lines.push(`Closing note: ${escape(finding.closingNote)}`, '');
        const recent = recentActivityLines(finding.recentActivity);
        if (recent.length) lines.push('#### Recent activity', '', ...recent.map(line => `- ${escape(line)}`), '');
        for (const path of finding.screenshots) {
            const filename = reportPathParts(path).at(-1) || path;
            const url = reportEvidenceLink(path, folder);
            lines.push(`${url && reportImagePattern.test(filename) ? '!' : ''}${link(filename, url)}`, '');
        }
        const otherEvidence = [...finding.recordings, ...finding.pages];
        if (otherEvidence.length) {
            lines.push(...otherEvidence.map(path => `- ${link(reportPathParts(path).at(-1) || path, reportEvidenceLink(path, folder))}`), '');
        }
    }
    return lines.join('\n');
}

function reportHtml(report, folder) {
    const html = document.implementation.createHTMLDocument(report.title);
    html.documentElement.lang = 'en';
    const charset = html.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    html.head.prepend(charset);
    const viewport = html.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    html.head.append(viewport);
    const style = html.createElement('style');
    style.textContent = `
        :root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
        body { max-width: 48rem; margin: auto; padding: 1.5rem; overflow-wrap: anywhere; }
        h2, h3 { margin: 0 0 .5rem; }
        section, .report-finding + .report-finding { border-top: 1px solid GrayText; margin-top: 1rem; padding-top: 1rem; }
        .report-prose { white-space: pre-wrap; }
        .report-screenshot { margin: 1rem 0; }
        .report-screenshot img { display: block; max-width: 100%; height: auto; }
        .report-screenshot figcaption { color: GrayText; }
        .recent-note-activity pre { white-space: pre-wrap; overflow-wrap: anywhere; }
        @media print { body { max-width: none; padding: 0; } h2, h3 { break-after: avoid; } }
    `;
    html.head.append(style);
    html.body.append(renderReportArticle(report, {folder}));
    return '<!doctype html>\n' + html.documentElement.outerHTML;
}

async function downloadSessionReport(extension) {
    reportDownloadStatus.textContent = '';
    let url;
    try {
        const session = selectedReportSession();
        const draft = reportDraft();
        const report = buildSessionReport(session, reportNotes().filter(note => !draft.excluded.has(note.id)), draft.outcome);
        const {filepath, fileprefix, folderStructure, sessionName} = sessionOptions;
        const filename = getFileName(filepath, fileprefix, 'session-report', extension,
            session?.name ?? sessionName, folderStructure, session?.startDate);
        const folder = filename.slice(0, filename.lastIndexOf('/') + 1);
        const isHtml = extension === 'html';
        const blob = new Blob([isHtml ? reportHtml(report, folder) : reportMarkdown(report, folder)],
            {type: isHtml ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8'});
        url = URL.createObjectURL(blob);
        await chrome.downloads.download({url, filename});
        reportDownloadStatus.textContent = 'Report download started.';
    } catch (error) {
        reportDownloadStatus.textContent = `Could not export the report. ${error.message}`;
    } finally {
        if (url) setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
}

reportSession.addEventListener('change', loadReportDraft);
reportSelectNotes.addEventListener('change', () => {
    const draft = reportDraft();
    draft.excluded = new Set(reportSelectNotes.checked ? [] : reportNotes().map(note => note.id));
    loadReportDraft();
});
reportOutcome.addEventListener('input', () => {
    reportDraft().outcome = reportOutcome.value;
    previewSessionReport();
});
authorizeReportFolder.addEventListener('click', () => void connectReportFolder(false));
changeReportFolder.addEventListener('click', () => void connectReportFolder(true));
document.getElementById('export-report-markdown').addEventListener('click', () => void downloadSessionReport('md'));
document.getElementById('export-report-html').addEventListener('click', () => void downloadSessionReport('html'));
