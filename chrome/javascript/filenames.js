// Exportable functions for testing
// These can be loaded via importScripts() OR imported as a module

// Zero-pad a number to specified width
function zeropadDigits(padthis, padding){
    return ("000000" + padthis).slice((-1 * padding));
}

// Sanitize session name to be filesystem-safe
function sanitizeSessionName(sessionName) {
    if (!sessionName) return "";
    return sessionName.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function localSessionDate(date = new Date()) {
    return [date.getFullYear(), zeropadDigits(date.getMonth() + 1, 2), zeropadDigits(date.getDate(), 2)].join('-');
}

function sessionTime(date) {
    return [date.getHours(), date.getMinutes(), date.getSeconds()].map(value => zeropadDigits(value, 2)).join('-');
}

function activeObservatronSession(sessions) {
    const latest = sessions.at(-1);
    return latest?.endedAt ? undefined : latest;
}

function nextSessionName(label, now, sessions, legacyName) {
    const startDate = localSessionDate(now);
    const time = sessionTime(now);
    const prefix = sanitizeSessionName(label) || 'session';
    const used = new Set(sessions.filter(session => session.startDate === startDate).map(session => session.name));
    used.add(sanitizeSessionName(legacyName));
    for (let number = 1; ; number++) {
        const suffix = number === 1 ? time : `${time}-${number}`;
        const name = `${prefix.slice(0, 19 - suffix.length).replace(/-$/, '')}-${suffix}`;
        if (!used.has(name)) return name;
    }
}

function getSessionFolder(filepath, sessionName, folderStructure, folderDate = localSessionDate()) {
    const name = sanitizeSessionName(sessionName);
    if (folderStructure === 'flat') return filepath + folderDate + (name ? `-${name}` : '') + '/';
    return filepath + folderDate.replaceAll('-', '/') + '/' + (name ? `${name}/` : '');
}

// Filenames use the capture time. A managed session can supply its own folder date.
function getFileName(filepath, fileprefix, filetype, extension, sessionName, folderStructure, folderDate) {
    const now = new Date();
    const date = localSessionDate(now);
    const timestamp = `${date}-${sessionTime(now)}-${zeropadDigits(now.getMilliseconds(), 3)}`;
    const folder = getSessionFolder(filepath, sessionName, folderStructure, folderDate ?? date);
    return `${folder}${fileprefix}${timestamp}-${filetype}.${extension}`;
}

// Export for module usage (ESM)
// This allows: import { zeropadDigits, getFileName } from './filenames.js'
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        zeropadDigits: zeropadDigits,
        sanitizeSessionName: sanitizeSessionName,
        getFileName,
        localSessionDate,
        nextSessionName
    };
}

// Export for ES6 modules
// This allows: import { zeropadDigits } from './filenames.js'
if (typeof window === 'undefined' && typeof exports !== 'undefined') {
    exports.zeropadDigits = zeropadDigits;
    exports.sanitizeSessionName = sanitizeSessionName;
    exports.getFileName = getFileName;
}
