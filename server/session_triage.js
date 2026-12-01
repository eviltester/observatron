import { createHash } from 'node:crypto';

export const triageCategories = {
    http: 'HTTP failures',
    console: 'Console errors and warnings',
    review: 'Review findings',
    monitor: 'Monitor findings'
};

const text = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const shorten = value => value.length > 240 ? value.slice(0, 239) + '…' : value;

function address(value) {
    if (typeof value !== 'string') return '';
    return value.split(/[?#]/, 1)[0];
}

function issue(category, signature, title, resource) {
    if (!signature) return [];
    return [{category, id: createHash('sha256').update(category + '\0' + signature).digest('hex'),
        title: shorten(title), resource}];
}

function reviewIssues(data) {
    const title = text(data.title) || 'Review';
    const report = title.split(' · ', 1)[0];
    if (data.error) return issue('review', report + '\0' + text(data.error), report + ' · ' + text(data.error), data.pageUrl || data.url);
    if (!data.reviewId || data.entry === undefined) return [];
    const entry = data.entry;
    if (title.endsWith(' · viewports')) {
        return ['violations', 'needsReview'].flatMap(field => Array.isArray(entry?.[field])
            ? entry[field].flatMap(rule => reviewIssues({...data, entry: rule, title: report + ' · ' + field}))
            : []);
    }
    if (!/ · (?:findings|violations|needsReview|issues|messages|errors|warnings|comments|alerts)$/i.test(title)) return [];
    const label = [entry?.help, entry?.message, entry?.title, entry?.description, entry?.url, entry?.id, entry].map(text).find(Boolean);
    if (!label) return [];
    const key = text(entry?.id) || text(entry?.code) || address(entry?.url) || label;
    return issue('review', title + '\0' + key, report + ' · ' + label, entry?.url || data.pageUrl);
}

function eventIssues({kind, data}) {
    if (kind === 'request') {
        const status = Number(data.status);
        const httpFailure = status >= 400 && status < 600;
        if (!httpFailure && data.result !== 'Failed') return [];
        const resource = address(data.url);
        const method = text(data.method) || 'Request';
        const problem = httpFailure ? 'HTTP ' + status : text(data.detail) || 'Request failed';
        return issue('http', [method, resource, problem].join('\0'), method + ' · ' + problem, resource);
    }
    if (kind === 'console') {
        const level = text(data.level);
        const message = text(data.message);
        if (!['console.error', 'console.warn', 'console.assert', 'JavaScript error'].includes(level) || !message) return [];
        return issue('console', level + '\0' + message, level + ' · ' + message, data.location || data.pageUrl);
    }
    if (kind === 'review') return reviewIssues(data);
    if (kind === 'finding') {
        const title = text(data.label || data.title);
        const resource = address(data.resourceUrl);
        return issue('monitor', [text(data.source), title, resource].join('\0'), title || 'Monitor finding', resource || data.pageUrl);
    }
    return [];
}

function reference(event) {
    return {id: event.id, time: event.time, tab: event.tab, title: event.title};
}

export function collectSessionTriage(events, selectedGroup) {
    const groups = new Map();
    const bugs = [];
    const matches = [];
    for (const event of events) {
        if (event.kind === 'note' && text(event.data.type).toLowerCase() === 'bug' && event.data.status === 'open') {
            if (!selectedGroup) bugs.push({...reference(event), pageUrl: event.data.pageUrl});
            continue;
        }
        const issues = new Map(eventIssues(event).map(item => [item.id, item]));
        for (const descriptor of issues.values()) {
            if (selectedGroup) {
                if (selectedGroup === descriptor.id) matches.push(reference(event));
                continue;
            }
            const group = groups.get(descriptor.id);
            if (group) {
                group.count++;
                group.first = reference(event);
            } else {
                const current = reference(event);
                groups.set(descriptor.id, {...descriptor, count: 1, first: current, latest: current});
            }
        }
    }
    return {groups: [...groups.values()].sort((a, b) => b.count - a.count || b.latest.time - a.latest.time),
        bugs, matches};
}
