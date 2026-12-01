import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { verifySessionArchive } from './session_archive.js';

async function* eventLines(filename) {
    let pending = '';
    for await (const chunk of createReadStream(filename, {encoding: 'utf8'})) {
        const lines = chunk.split('\n');
        for (const line of lines.slice(0, -1)) {
            if (pending.length + line.length > 12 * 1024 ** 2) throw new Error('An archive event exceeds the size limit.');
            yield pending + line;
            pending = '';
        }
        pending += lines.at(-1);
        if (pending.length > 12 * 1024 ** 2) throw new Error('An archive event exceeds the size limit.');
    }
    if (pending) yield pending;
}

export async function prepareSessionImport(filename, directory, validateEvent) {
    const manifest = await verifySessionArchive(filename, directory);
    const {session, evidence} = manifest;
    const file = join(directory, 'events.sqlite');
    const staging = new DatabaseSync(file);
    try {
        staging.exec(`CREATE TABLE events (id TEXT PRIMARY KEY, sequence INTEGER, time REAL, kind TEXT,
            tab TEXT, url TEXT, data TEXT)`);
        const add = staging.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?)');
        staging.exec('BEGIN');
        const assets = new Map(evidence.map(item => [item.id, item]));
        let count = 0;
        let foundSession = false;
        for await (const line of eventLines(join(directory, 'events.ndjson'))) {
            const event = JSON.parse(line);
            validateEvent(event);
            if (event.sessionId !== session.id) throw new Error('The archive contains an event from another session.');
            if (event.kind === 'session') {
                if (event.sequence !== session.sequence || JSON.stringify(event.data) !== JSON.stringify(session.data)) {
                    throw new Error('The session metadata does not match its timeline.');
                }
                foundSession = true;
            }
            if (event.kind === 'attachment') {
                const asset = assets.get(event.id);
                if (asset ? asset.bytes !== event.data.bytes || asset.filename !== event.data.filename : !event.data.error) {
                    throw new Error('An evidence file does not match its timeline entry.');
                }
                assets.delete(event.id);
            }
            const url = event.data.url || event.data.pageUrl;
            add.run(event.id, event.sequence, event.time, event.kind, event.tab ?? null,
                typeof url === 'string' ? url : null, JSON.stringify(event.data));
            count++;
        }
        if (!foundSession || assets.size || count !== manifest.events.count) {
            throw new Error('The archive counts do not match its timeline.');
        }
        staging.exec('COMMIT');
    } finally {
        staging.close();
    }
    const hash = createHash('sha256').update(JSON.stringify([session, manifest.events.sha256,
        [...evidence].sort((left, right) => left.id.localeCompare(right.id))])).digest('hex');
    return {manifest, file, hash, directory};
}
