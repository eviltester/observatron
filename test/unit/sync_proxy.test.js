import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const worker = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../chrome/javascript/sync_proxy.js'), 'utf8')

function setup() {
    const priorProxy = {mode: 'system'}
    let value = priorProxy
    const storage = {}
    const settings = {
        get: vi.fn(async () => ({value, levelOfControl: value === priorProxy ? 'controllable_by_this_extension' : 'controlled_by_this_extension'})),
        set: vi.fn(async next => { value = next.value }),
        clear: vi.fn(async () => { value = priorProxy })
    }
    const report = vi.fn(async (pairing, path, request) => {
        const {action} = JSON.parse(request.body)
        if (action === 'stop') {
            expect(value).toBe(priorProxy)
            return {state: 'complete', entries: 2}
        }
        return {state: 'capturing', port: 39501, entries: 0}
    })
    const context = createContext({
        chrome: {
            proxy: {settings},
            storage: {local: {
                get: vi.fn(async () => storage),
                set: vi.fn(async changes => Object.assign(storage, changes)),
                remove: vi.fn(async key => { delete storage[key] })
            }}
        },
        syncPairing: {serverId: 'server'}, syncRecording: {state: 'recording', sessionId: 'session', serverId: 'server'},
        syncRunId: 'profile', syncConnection: 'online', syncRequest: report,
        publishSyncStatus: vi.fn(), resetSyncedRequests: vi.fn()
    })
    runInContext(worker, context)
    return {run: script => runInContext(script, context), settings, report, storage}
}

describe('mitmproxy capture and Chrome settings', () => {
    it('applies only a regular-profile proxy and clears it before importing on pause', async () => {
        const {run, settings, report, storage} = setup()
        expect(run('syncSendsChromeTraffic()')).toBe(true)
        await run("updateSyncProxyPreferences({enabled: true, mode: 'import', sendChromeTraffic: false})")
        expect(run('syncSendsChromeTraffic()')).toBe(false)
        expect(settings.set).toHaveBeenCalledWith({scope: 'regular_only', value: {mode: 'pac_script', pacScript: {
            data: expect.stringContaining('PROXY 127.0.0.1:39501; DIRECT')
        }}})
        await run('refreshSyncProxy()')
        expect(JSON.parse(report.mock.lastCall[2].body).action).toBe('status')
        await run("syncRecording.state = 'paused'; refreshSyncProxy()")
        expect(settings.clear).toHaveBeenCalledWith({scope: 'regular_only'})
        expect(storage.observatronSyncProxyLease).toBeUndefined()
        expect(run('syncProxyStatus')).toMatchObject({state: 'complete', count: 2})
    })

    it('reports startup failures and leaves the previous proxy in place', async () => {
        const {run, settings, report} = setup()
        report.mockRejectedValueOnce(Object.assign(new Error('Install mitmproxy on the server.'), {status: 503}))
        await run("updateSyncProxyPreferences({enabled: true, mode: 'live', sendChromeTraffic: true})")
        expect(settings.set).not.toHaveBeenCalled()
        expect(settings.clear).not.toHaveBeenCalled()
        expect(run('syncSendsChromeTraffic()')).toBe(true)
        expect(run('syncProxyStatus')).toMatchObject({state: 'error', message: 'Install mitmproxy on the server.'})
    })
})
