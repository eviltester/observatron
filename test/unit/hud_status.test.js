import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), '../../chrome/javascript')
const sources = ['shared.js', 'capture_report.js', 'accessibility_scan.js', 'hud_status.js']
  .map(file => readFileSync(resolve(scripts, file), 'utf8')).join('\n')

it('summarizes current-page reviews, per-tab monitors and saved AutoNotes for the HUD', async () => {
  const current = 'https://example.test/current'
  const previous = 'https://example.test/previous'
  const chrome = {
    storage: {
      session: {get: vi.fn().mockResolvedValue({
        'observatron-capture:7': {traffic: {total: 5, running: true}, 'network-errors': {total: 2}, console: {total: 4}},
        'observatron-accessibility:7': {url: current, viewports: [{violations: [{}]}, {violations: [{}, {}], needsReview: [{}]}]},
        'observatron-html-comments:7': {url: previous, comments: ['old comment']},
        'observatron-html-comments:7:notes': {url: current},
        'observatron-broken-links:7': {url: current, findings: [{}], running: true},
        'observatron-broken-images:7': {url: current, findings: [{}, {}]}
      })},
      local: {get: vi.fn().mockResolvedValue({observatron_notes: [{type: 'AutoNote'}, {type: 'autonote'}, {type: 'note'}]})}
    },
    tabs: {sendMessage: vi.fn().mockResolvedValue(undefined)}
  }
  const {getHudStatus, notifyHudAfterReportChanges} = runInNewContext(
    `${sources}\n({getHudStatus, notifyHudAfterReportChanges})`,
    {chrome, isTabOnEngagedDomain: url => url === current})

  expect(await getHudStatus(7, current)).toEqual({
    observing: true,
    axe: {count: 3, needsReview: 1, running: false},
    comments: {count: 0, running: true},
    links: {count: 1, running: true},
    images: {count: 2, running: false},
    traffic: {count: 5, running: true},
    networkErrors: {count: 2, running: false},
    console: {count: 4, running: false},
    autoNotes: 2
  })
  expect(await getHudStatus(7, previous)).toMatchObject({observing: false, comments: {count: 1, running: false}})

  notifyHudAfterReportChanges({'observatron-capture:7': {}, 'observatron-html-comments:7:notes': {}, htmlCommentHashes: {}})
  expect(chrome.tabs.sendMessage).toHaveBeenCalledOnce()
  expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(7, {method: 'observatronHudChanged'}, {frameId: 0})
})

it('keeps the HUD visibility and position per tab and queues a destination after opening the side panel', async () => {
  const session = {}
  const chrome = {
    scripting: {executeScript: vi.fn().mockResolvedValue([])},
    sidePanel: {open: vi.fn().mockResolvedValue(undefined)},
    storage: {
      session: {
        get: vi.fn(async key => typeof key === 'string' ? {[key]: session[key]} : session),
        set: vi.fn(async values => Object.assign(session, values)),
        remove: vi.fn(async key => { delete session[key] })
      },
      local: {get: vi.fn().mockResolvedValue({})}
    },
    tabs: {sendMessage: vi.fn().mockResolvedValue(undefined)}
  }
  const showSidePanel = vi.fn().mockResolvedValue(undefined)
  const {readHud, setHudVisibility, saveHudPosition, openHudDestination} = runInNewContext(
    `${sources}\n({readHud, setHudVisibility, saveHudPosition, openHudDestination})`,
    {chrome, crypto, showSidePanel, isTabOnEngagedDomain: () => false})
  const url = 'https://example.test/'

  expect(await readHud(7, url)).toEqual({visible: false})
  await setHudVisibility(7, true)
  expect(chrome.scripting.executeScript).toHaveBeenCalledWith({target: {tabId: 7}, files: ['javascript/observatron_hud.js']})
  expect(showSidePanel).toHaveBeenCalledOnce()
  expect(await readHud(7, url)).toMatchObject({visible: true, snapshot: {observing: false}})
  await expect(saveHudPosition(7, {left: -1, top: 100})).rejects.toThrow('Invalid HUD position.')
  await saveHudPosition(7, {left: 150, top: 100})
  expect(await readHud(7, 'https://outside.test/', false)).toMatchObject({visible: true, allowed: false, position: {left: 150, top: 100}})
  expect(await readHud(8, url)).toEqual({visible: false})

  const opening = openHudDestination(7, 'networkErrors')
  expect(chrome.sidePanel.open).toHaveBeenCalledWith({tabId: 7})
  expect(session['observatron-hud:7:destination']).toBeUndefined()
  await opening
  expect(session['observatron-hud:7:destination']).toMatchObject({destination: 'networkErrors'})

  await setHudVisibility(7, false)
  expect(await readHud(7, url)).toEqual({visible: false})
  expect(chrome.tabs.sendMessage).toHaveBeenLastCalledWith(7, {method: 'observatronHudVisibilityChanged'}, {frameId: 0})
})

it('cycles only changed numbers and keeps their colors across page navigation', async () => {
  const current = 'https://example.test/current'
  const initial = {'observatron-hud:7': true, 'observatron-capture:7': {traffic: {total: 0}}}
  const session = {...initial}
  const chrome = {storage: {
    session: {
      get: vi.fn(async keys => Object.fromEntries(keys.map(key => [key, session[key]]))),
      set: vi.fn(async values => Object.assign(session, values))
    },
    local: {get: vi.fn().mockResolvedValue({})}
  }}
  const readHud = runInNewContext(`${sources}\nreadHud`, {chrome, isTabOnEngagedDomain: () => true})
  expect((await readHud(7, current)).colors).toMatchObject({traffic: '', comments: ''})

  session['observatron-capture:7'] = {traffic: {total: 1}}
  session['observatron-html-comments:7'] = {url: current, comments: ['first']}
  const first = (await readHud(7, current)).colors
  expect(first).toMatchObject({traffic: '#b91c1c', comments: '#b91c1c', networkErrors: ''})
  expect((await readHud(7, current)).colors).toEqual(first)

  session['observatron-capture:7'] = {traffic: {total: 2}}
  const next = await readHud(7, 'https://example.test/next')
  expect(next.colors).toMatchObject({traffic: '#166534', comments: '#166534', networkErrors: ''})
  expect(next.snapshot.comments.count).toBe(0)
})
