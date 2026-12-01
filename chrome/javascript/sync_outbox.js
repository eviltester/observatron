'use strict';

const syncOutboxLimit = 512 * 1024 * 1024;
const syncBatchLimit = 12 * 1024 * 1024;
const syncControlReserve = 128 * 1024;
let syncDatabase;

function openSyncOutbox() {
    if (!syncDatabase) {
        syncDatabase = new Promise((resolve, reject) => {
            const request = indexedDB.open('observatron-sync', 1);
            request.onupgradeneeded = () => {
                request.result.createObjectStore('queue', {keyPath: 'sequence', autoIncrement: true});
                request.result.createObjectStore('usage');
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        }).catch(error => {
            syncDatabase = undefined;
            throw error;
        });
    }
    return syncDatabase;
}

function syncDbRequest(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function editSyncOutbox(edit) {
    const db = await openSyncOutbox();
    const tx = db.transaction(['queue', 'usage'], 'readwrite', {durability: 'strict'});
    const committed = new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || new Error('The sync queue transaction was interrupted.'));
    });
    // Handle both the request and transaction rejection if the storage provider fails.
    committed.catch(() => {});
    const queue = tx.objectStore('queue');
    const meta = tx.objectStore('usage');
    try {
        const usage = await syncDbRequest(meta.get('queue')) || {bytes: 0, count: 0};
        await edit(queue, usage);
        meta.put(usage, 'queue');
        await committed;
        return usage;
    } catch (error) {
        try { tx.abort(); } catch { /* The transaction already ended. */ }
        throw error;
    }
}

async function appendSyncItems(items) {
    const encoder = new TextEncoder();
    let size = 0;
    for (const item of items) {
        item.size = item.blob ? item.blob.size : encoder.encode(JSON.stringify(item.event)).length + 64;
        if (!item.blob && item.size > syncBatchLimit - 256) throw new Error('An event exceeds the server upload limit.');
        size += item.size;
    }
    return editSyncOutbox((queue, usage) => {
        const control = items.every(item => ['session', 'capture-gap'].includes(item.event?.kind) ||
            (item.event?.kind === 'attachment' && item.event.data.error));
        const limit = control ? syncOutboxLimit : syncOutboxLimit - syncControlReserve;
        if (usage.bytes + size > limit) throw new Error('The offline queue reached 512 MiB.');
        for (const item of items) queue.add(item);
        usage.bytes += size;
        usage.count += items.length;
    });
}

async function readSyncItems() {
    const db = await openSyncOutbox();
    return syncDbRequest(db.transaction('queue').objectStore('queue').getAll(undefined, 100));
}

async function acknowledgeSyncItems(items) {
    return editSyncOutbox((queue, usage) => {
        for (const item of items) {
            queue.delete(item.sequence);
            usage.bytes -= item.size;
            usage.count--;
        }
    });
}

async function readSyncUsage() {
    const db = await openSyncOutbox();
    return await syncDbRequest(db.transaction('usage').objectStore('usage').get('queue')) || {count: 0, bytes: 0};
}
