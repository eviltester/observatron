export function searchExcerpt(data, query) {
    const term = query.toLowerCase();
    const fields = [data.text, data.message, data.detail, data.title, data.url, data.pageUrl, data.resourceUrl,
        data.requestBody?.text, data.responseBody?.text, JSON.stringify(data)];
    for (const field of fields) {
        if (typeof field !== 'string') continue;
        const match = field.toLowerCase().indexOf(term);
        if (match < 0) continue;
        const start = Math.max(0, match - 50);
        const end = Math.min(field.length, match + term.length + 90);
        return (start ? '…' : '') + field.slice(start, end) + (end < field.length ? '…' : '');
    }
    return '';
}

export function compareIssueGroups(baseline, candidate) {
    const earlier = new Map(baseline.map(group => [group.id, group]));
    const changes = {new: [], recurring: [], resolved: []};
    for (const group of candidate) {
        const previous = earlier.get(group.id);
        earlier.delete(group.id);
        const trend = previous ? 'recurring' : 'new';
        changes[trend].push({category: group.category, title: group.title, resource: group.resource,
            baseline: previous && {count: previous.count, event: previous.latest.id},
            candidate: {count: group.count, event: group.latest.id}});
    }
    for (const group of earlier.values()) {
        changes.resolved.push({category: group.category, title: group.title, resource: group.resource,
            baseline: {count: group.count, event: group.latest.id}});
    }
    return changes;
}
