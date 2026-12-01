import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import archiver from 'archiver';
import yauzl from 'yauzl';

export const archiveUuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const digestPattern = /^[\da-f]{64}$/;

async function fingerprint(stream, destination) {
    const sha256 = createHash('sha256');
    let bytes = 0;
    async function* countChunks() {
        for await (const chunk of stream) {
            sha256.update(chunk);
            bytes += chunk.length;
            yield chunk;
        }
    }
    if (destination) await pipeline(Readable.from(countChunks()), createWriteStream(destination, {flags: 'wx'}));
    else for await (const chunk of countChunks()) { void chunk; }
    return {bytes, sha256: sha256.digest('hex')};
}

function validFingerprint(entry) {
    return Number.isSafeInteger(entry?.bytes) && entry.bytes >= 0 && digestPattern.test(entry.sha256);
}

async function readManifest(stream) {
    const parts = [];
    let size = 0;
    for await (const part of stream) {
        size += part.length;
        if (size > 16 * 1024 ** 2) throw new Error('The archive manifest is too large.');
        parts.push(part);
    }
    const manifest = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (manifest?.format !== 'observatron-session' || manifest.version !== 1 || !archiveUuid.test(manifest.id) ||
        !archiveUuid.test(manifest.session?.id) || !Number.isSafeInteger(manifest.session.sequence) ||
        manifest.session.sequence < 1 || manifest.session.data?.state !== 'finished' ||
        typeof manifest.session.data.name !== 'string' || !Number.isFinite(Date.parse(manifest.archivedAt)) ||
        !validFingerprint(manifest.events) || !Number.isSafeInteger(manifest.events.count) || manifest.events.count < 1 ||
        !Array.isArray(manifest.evidence) || !manifest.evidence.every(entry =>
            archiveUuid.test(entry?.id) && typeof entry.filename === 'string' && validFingerprint(entry))) {
        throw new Error('The ZIP does not contain a supported Observatron session manifest.');
    }
    return manifest;
}

export async function verifySessionArchive(filename, extractTo) {
    const zip = await yauzl.openPromise(filename, {autoClose: false, strictFileNames: true});
    try {
        const entries = new Map();
        for await (const entry of zip.eachEntry()) {
            if (entry.fileName !== 'manifest.json' && entry.fileName !== 'events.ndjson' &&
                !/^evidence\/[\da-f-]{36}$/i.test(entry.fileName)) throw new Error('Unsupported file in the archive.');
            if (entries.has(entry.fileName)) throw new Error('Duplicate file in the archive.');
            entries.set(entry.fileName, entry);
        }
        if (!entries.has('manifest.json')) throw new Error('The archive manifest is missing.');
        const manifest = await readManifest(await zip.openReadStreamPromise(entries.get('manifest.json')));
        const expected = new Map([['events.ndjson', manifest.events]]);
        for (const asset of manifest.evidence) {
            const name = 'evidence/' + asset.id;
            if (expected.has(name)) throw new Error('Evidence is listed more than once in the archive.');
            expected.set(name, asset);
        }
        if (entries.size !== expected.size + 1) throw new Error('The archive files do not match the manifest.');
        if (extractTo) await mkdir(join(extractTo, 'evidence'));
        for (const [name, file] of expected) {
            const entry = entries.get(name);
            if (!entry || file.bytes !== entry.uncompressedSize) throw new Error('An archive file is missing or has the wrong size.');
            const actual = await fingerprint(await zip.openReadStreamPromise(entry), extractTo && join(extractTo, name));
            if (file.bytes !== actual.bytes || file.sha256 !== actual.sha256) throw new Error('An archive file failed its integrity check.');
        }
        return manifest;
    } finally {
        if (zip.isOpen) {
            const closed = once(zip, 'close');
            zip.close();
            await closed;
        }
    }
}

export async function writeSessionArchive(filename, {id, session, events, evidence}) {
    const directory = await mkdtemp(join(dirname(filename), '.writing-'));
    try {
        const ndjson = join(directory, 'events.ndjson');
        let count = 0;
        const lines = function* () {
            for (const event of events) {
                count++;
                yield JSON.stringify(event) + '\n';
            }
        };
        await pipeline(Readable.from(lines()), createWriteStream(ndjson));
        const files = [];
        for (const asset of evidence) {
            const integrity = await fingerprint(createReadStream(asset.path));
            if (asset.bytes !== integrity.bytes) throw new Error('An evidence file changed before it could be archived.');
            files.push({id: asset.id, filename: asset.filename, ...integrity});
        }
        const manifest = {format: 'observatron-session', version: 1, id, archivedAt: new Date().toISOString(), session,
            events: {count, ...await fingerprint(createReadStream(ndjson))}, evidence: files};
        const temporary = join(directory, 'archive.zip');
        const archive = archiver('zip');
        const saved = pipeline(archive, createWriteStream(temporary));
        archive.append(JSON.stringify(manifest, null, 2) + '\n', {name: 'manifest.json'});
        archive.file(ndjson, {name: 'events.ndjson'});
        for (const asset of evidence) archive.file(asset.path, {name: 'evidence/' + asset.id});
        await Promise.all([archive.finalize(), saved]);
        await verifySessionArchive(temporary);
        const handle = await open(temporary, 'r+');
        try { await handle.sync(); } finally { await handle.close(); }
        await rename(temporary, filename);
        return manifest;
    } finally {
        await rm(directory, {recursive: true, force: true});
    }
}
