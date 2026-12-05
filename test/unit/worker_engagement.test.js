import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { createChromeMock } from '../mocks/chrome.mock.js'

const scripts = resolve(dirname(fileURLToPath(import.meta.url)), '../../chrome/javascript')
const workerSource = readFileSync(resolve(scripts, 'worker.js'), 'utf8')
const optionsSource = readFileSync(resolve(scripts, 'observatron_options.js'), 'utf8')
const rulesSource = readFileSync(resolve(scripts, 'traffic_rules.js'), 'utf8')
const sharedSource = readFileSync(resolve(scripts, 'shared.js'), 'utf8')
const noteSource = readFileSync(resolve(scripts, 'note_parser.js'), 'utf8')
const menuSource = readFileSync(resolve(scripts, 'context_menu.js'), 'utf8')
const filenamesSource = readFileSync(resolve(scripts, 'filenames.js'), 'utf8')
const actionsHistorySource = readFileSync(resolve(scripts, 'actions_history.js'), 'utf8')
const pageActionsSource = readFileSync(resolve(scripts, 'page_actions.js'), 'utf8')
const syncRedactionSource = readFileSync(resolve(scripts, 'sync_redaction.js'), 'utf8')
const captureReportSource = readFileSync(resolve(scripts, 'capture_report.js'), 'utf8')
const recentActivitySource = readFileSync(resolve(scripts, 'recent_activity.js'), 'utf8')

function startWorker(storage, restore = Promise.resolve(storage)) {
  const chrome = createChromeMock()
  chrome.storage.local.get.mockReturnValue(restore)
  chrome.storage.local.set.mockImplementation(async items => Object.assign(storage, items))
  chrome.storage.session = {
    get: vi.fn((keys, callback) => {
      callback?.({})
      return Promise.resolve({})
    }),
    set: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined)
  }
  chrome.tabs.onCreated = { addListener: vi.fn() }
  chrome.tabs.onActivated = { addListener: vi.fn() }
  chrome.tabs.onRemoved = { addListener: vi.fn() }
  chrome.webNavigation.onBeforeNavigate = {addListener: vi.fn()}
  chrome.webNavigation.onCommitted = {addListener: vi.fn()}
  chrome.webNavigation.onErrorOccurred = {addListener: vi.fn()}

  const context = createContext({
    chrome,
    URL,
    captureSessions: new Map(),
    notifyHudAfterReportChanges: vi.fn(),
    importScripts: vi.fn()
  })
  runInContext(optionsSource, context)
  runInContext(rulesSource, context)
  runInContext(sharedSource, context)
  runInContext(noteSource, context)
  runInContext(menuSource, context)
  runInContext(filenamesSource, context)
  runInContext(actionsHistorySource, context)
  runInContext(syncRedactionSource, context)
  runInContext(captureReportSource, context)
  runInContext(recentActivitySource, context)
  runInContext(workerSource, context)
  return { chrome, context }
}

describe('worker engagement', () => {
  it('ends the active session and starts fresh without discarding history', async () => {
    const storage = {observatron: {engaged: false}, observatron_sessions: [{id: 'old', name: 'old', charter: 'Original'}]}
    const {context} = startWorker(storage)
    await runInContext('optionsReady', context)
    await expect(runInContext("endObservatronSession('another')", context)).rejects.toThrow(/active session changed/i)
    await runInContext("endObservatronSession('old', '2026-12-05T12:00:00.000Z')", context)
    expect(storage.observatron_sessions).toEqual([
      {id: 'old', name: 'old', charter: 'Original', endedAt: '2026-12-05T12:00:00.000Z'}
    ])
    expect(runInContext('currentOutput().session', context)).toBeUndefined()
    await runInContext("saveSession({method: 'startSession', label: 'follow up', charter: 'Recheck the fix'})", context)
    expect(storage.observatron_sessions).toHaveLength(2)
    expect(runInContext('currentOutput().session.charter', context)).toBe('Recheck the fix')
  })

  it('reports the reason End Session failed and confirms a safe retry from the panel', async () => {
    const session = {id: 'active', name: 'Active'}
    const storage = {observatron_sessions: [session]}
    const {chrome, context} = startWorker(storage)
    const endSession = vi.fn().mockRejectedValueOnce(new Error('The offline queue reached 512 MiB.'))
    context.observatronSync = {restore: vi.fn(), endSession}
    const listener = chrome.runtime.onMessage.addListener.mock.calls[0][0]
    const sender = {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}
    const clickEnd = () => new Promise(resolve => {
      expect(listener({method: 'endSession', sessionId: 'active'}, sender, resolve)).toBe(true)
    })

    await expect(clickEnd()).resolves.toEqual({error: 'The offline queue reached 512 MiB.'})
    expect(storage.observatron_sessions).toEqual([session])
    const ended = await clickEnd()
    expect(ended).toEqual({success: true, sessions: [{...session, endedAt: expect.any(String)}]})
    await expect(clickEnd()).resolves.toEqual(ended)
    expect(endSession).toHaveBeenCalledTimes(2)
  })

  it('validates remote settings and preserves concurrent option edits', async () => {
    const storage = {observatron: {onClickEvents: false}}
    const {context} = startWorker(storage)
    await runInContext('optionsReady', context)
    expect(() => runInContext('validateMcpOptionEdits({engaged: false})', context)).toThrow(/cannot be changed/)
    expect(() => runInContext('validateMcpOptionEdits({sidepanelTextScale: 301})', context)).toThrow(/Invalid value/)
    const edits = runInContext('validateMcpOptionEdits({sidepanelTheme: "dark", observedDomains: "EXAMPLE.com\\nexample.com"})', context)
    expect(edits).toEqual({sidepanelTheme: 'dark', observedDomains: 'example.com'})
    await runInContext(`Promise.all([
      writeObservatronOptions(current => ({...current, ...validateMcpOptionEdits({sidepanelTheme: "dark"})})),
      writeObservatronOptions(current => ({...current, ...validateMcpOptionEdits({autoConsoleLogging: true})}))
    ])`, context)
    expect(storage.observatron).toMatchObject({sidepanelTheme: 'dark', autoConsoleLogging: true, onClickEvents: false})
  })

  it('waits for the saved hostname before handling a waking navigation and status request', async () => {
    const storage = {
      observatron: { engaged: true, onPageLoad: false, onPageLoadDetectHtmlComments: true },
      observatronEngagedDomain: 'example.com'
    }
    let finishRestore
    const restore = new Promise(resolve => { finishRestore = resolve })
    const { chrome, context } = startWorker(storage, restore)
    const report = {url: 'https://example.com/a', comments: ['review me']}
    let finishReport
    chrome.tabs.sendMessage.mockReturnValue(new Promise(resolve => { finishReport = resolve }))
    chrome.tabs.get.mockImplementation((id, callback) => {
      callback({ id, url: id === 1 ? 'https://example.com/a' : 'https://other.example/a' })
    })
    const navigate = chrome.webNavigation.onCompleted.addListener.mock.calls[0][0]
    const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
    const respond = vi.fn()

    navigate({ tabId: 1, frameId: 0 })
    navigate({ tabId: 2, frameId: 0 })
    expect(onMessage({ method: 'getStatus' }, {}, respond)).toBe(true)
    expect(chrome.tabs.get).not.toHaveBeenCalled()
    expect(respond).not.toHaveBeenCalled()

    finishRestore(storage)
    await runInContext('optionsReady', context)

    expect(respond).toHaveBeenCalledWith(expect.objectContaining({ engaged: true, domain: 'example.com' }))
    await vi.waitFor(() => expect(chrome.tabs.sendMessage).toHaveBeenCalledTimes(1))
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1, {method: 'scanCommentsForSave'}, {frameId: 0})
    expect(chrome.storage.session.set).toHaveBeenCalledWith({'observatron-html-comments:1': {url: report.url, running: true}})
    finishReport(report)
    await vi.waitFor(() => expect(chrome.storage.session.set).toHaveBeenCalledWith({'observatron-html-comments:1': report}))
    expect(chrome.downloads.download).not.toHaveBeenCalled()
  })

  it('preserves the automatic notes preference from older HTML comment settings', async () => {
    const { chrome, context } = startWorker({
      observatron: {engaged: true, onPageLoad: false, onPageLoadLogHtmlCommentsAsNotes: true},
      observatronEngagedDomain: 'example.com'
    })
    chrome.tabs.sendMessage.mockResolvedValue(undefined)
    await runInContext('optionsReady', context)
    chrome.webNavigation.onCompleted.addListener.mock.calls[0][0]({tabId: 1, frameId: 0, documentId: 'new-document'})
    await vi.waitFor(() => expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(1,
      {method: 'scanHtmlComments', detectEnabled: true, seenHashes: [], returnResult: true}, {documentId: 'new-document'}))
    expect(chrome.storage.session.set).toHaveBeenCalledWith({'observatron-html-comments:1:notes': {url: 'https://example.com'}})
    await vi.waitFor(() => expect(chrome.storage.session.remove).toHaveBeenCalledWith('observatron-html-comments:1:notes'))
  })

  it('opens the side panel from the toolbar while preserving the observation state', async () => {
    for (const engaged of [false, true]) {
      const storage = {
        observatron: {engaged, onPageLoad: false},
        observatronEngagedDomain: engaged ? 'example.com' : null
      }
      const {chrome, context} = startWorker(storage)
      await runInContext('optionsReady', context)
      chrome.storage.local.set.mockClear()
      const clickToolbar = chrome.action.onClicked.addListener.mock.calls[0][0]

      clickToolbar({id: 3, url: 'https://staging.example.test/'})
      expect(chrome.sidePanel.open).toHaveBeenCalledWith({tabId: 3})
      await runInContext('engagementChange', context)
      expect(chrome.storage.local.set).not.toHaveBeenCalled()
      expect(storage.observatron.engaged).toBe(engaged)
      expect(storage.observatronEngagedDomain).toBe(engaged ? 'example.com' : null)
    }
  })

  it('persists the observed tab hostname and clears it on disengagement after a restart', async () => {
    const storage = { observatron: { engaged: false, onPageLoad: false } }
    const first = startWorker(storage)
    const tab = { id: 3, url: 'https://staging.example.test/' }
    const clickMenu = first.chrome.contextMenus.onClicked.addListener.mock.calls[0][0]
    clickMenu({menuItemId: 'startObserving'}, tab)
    await runInContext('engagementChange', first.context)

    expect(storage).toMatchObject({
      observatron: { engaged: true, observedDomains: 'staging.example.test' }, observatronEngagedDomain: 'staging.example.test'
    })

    const restarted = startWorker(storage)
    const clickMenuAfterRestart = restarted.chrome.contextMenus.onClicked.addListener.mock.calls[0][0]
    clickMenuAfterRestart({menuItemId: 'stopObserving'}, tab)
    await runInContext('engagementChange', restarted.context)

    expect(storage).toMatchObject({
      observatron: { engaged: false, observedDomains: 'staging.example.test' }, observatronEngagedDomain: null
    })
  })

  it('adds the full tab hostname without changing observation state and matches only hostname text', async () => {
    const storage = {observatron: {engaged: false, observedDomains: 'example.test'}}
    const {chrome, context} = startWorker(storage)
    const url = 'https://testpages.other.test:8443/path'
    chrome.tabs.get.mockResolvedValue({id: 7, url})
    await runInContext('optionsReady', context)
    const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
    const response = await new Promise(resolve => onMessage({method: 'addObservedDomain', tabId: 7, pageUrl: url},
      {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}, resolve))
    expect(response).toEqual({success: true})
    expect(storage.observatron).toMatchObject({engaged: false, observedDomains: 'example.test\ntestpages.other.test'})
    const allowed = runInContext('url => isPageInObservedScope(url, options)', context)
    expect(allowed('https://docs.example.test/')).toBe(true)
    expect(allowed('https://testpages.other.test/')).toBe(true)
    expect(allowed('https://other.test/example.test?to=testpages.other.test')).toBe(false)
  })

  it('resets a legacy engaged flag when there is no saved hostname', async () => {
    const storage = { observatron: { engaged: true } }
    const { chrome, context } = startWorker(storage)
    await runInContext('optionsReady', context)

    expect(storage.observatron.engaged).toBe(false)
    expect(chrome.tabs.query).not.toHaveBeenCalled()
  })

  it('puts the side panel first and shares observation state between the menu and the panel', async () => {
    const storage = {observatron: {engaged: false, onPageLoad: false}}
    const {chrome, context} = startWorker(storage)
    await runInContext('optionsReady', context)
    chrome.runtime.onInstalled.addListener.mock.calls[0][0]()

    const items = chrome.contextMenus.create.mock.calls.map(([item]) => item)
    expect(items.filter(item => !item.parentId).map(item => item.title || item.type)).toEqual([
      'Show Side Panel', 'separator', 'Tools', 'Start Observing', 'Stop Observing', 'Options'
    ])
    expect(items.filter(item => item.parentId === 'tools').map(item => item.title)).toEqual([
      'Take Screenshot Now', 'Start Region Recording', 'Save as MHTML Now', 'Take Note', 'Save Comments'
    ])
    expect(chrome.contextMenus.onClicked.addListener).toHaveBeenCalledTimes(1)

    const menuClick = chrome.contextMenus.onClicked.addListener.mock.calls[0][0]
    const tab = {id: 8, url: 'https://example.com/'}
    chrome.tabs.get.mockImplementation((id, callback) => {
      callback?.(tab)
      return Promise.resolve(tab)
    })
    menuClick({menuItemId: 'showSidePanel'}, tab)
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({tabId: tab.id})
    menuClick({menuItemId: 'startObserving'}, tab)
    await runInContext('engagementChange', context)
    expect(storage.observatronEngagedDomain).toBe('example.com')
    expect(chrome.contextMenus.update).toHaveBeenCalledWith('stopObserving', {enabled: true}, expect.any(Function))

    const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
    const sidePanel = {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}
    const request = (action, target = tab) => new Promise(resolve => {
      expect(onMessage({method: 'changeObservation', action, tabId: target.id, pageUrl: target.url}, sidePanel, resolve)).toBe(true)
    })
    expect(await request('stop')).toEqual({success: true})
    expect(storage.observatronEngagedDomain).toBeNull()
    chrome.tabs.onUpdated.addListener.mock.calls[0][0](tab.id, {status: 'complete'}, tab)
    await runInContext('optionsReady', context)
    expect(chrome.sidePanel.setOptions).toHaveBeenCalledWith({path: 'sidepanel/sidepanel.html', enabled: true})

    expect(await request('start', {...tab, url: 'https://previous.example/'}))
      .toEqual({error: 'The target page changed. Try again on the current page.'})
    expect(await request('start')).toEqual({success: true})
    expect(storage.observatronEngagedDomain).toBe('example.com')
    menuClick({menuItemId: 'stopObserving'}, tab)
    await runInContext('engagementChange', context)
    expect(storage.observatronEngagedDomain).toBeNull()
    expect(chrome.contextMenus.update).toHaveBeenCalledWith('startObserving', {enabled: true}, expect.any(Function))
  })
})

function mockActionsHistorySession(chrome, quota, values = {}) {
  const keysOf = keys => keys === undefined ? Object.keys(values) : [keys].flat()
  const measure = (items, keys = Object.keys(items)) => keys.reduce((sum, key) =>
    sum + (Object.hasOwn(items, key) ? Buffer.byteLength(key + JSON.stringify(items[key])) : 0), 0)
  Object.assign(chrome.storage.session, {
    QUOTA_BYTES: quota,
    get: vi.fn(async keys => Object.fromEntries(keysOf(keys).map(key => [key, values[key]]))),
    getKeys: vi.fn(async () => Object.keys(values)),
    getBytesInUse: vi.fn(async keys => measure(values, keysOf(keys))),
    set: vi.fn(async items => {
      if (measure({...values, ...items}) > quota) throw new Error('Session storage quota bytes exceeded.')
      Object.assign(values, items)
    }),
    remove: vi.fn(async keys => { for (const key of keysOf(keys)) delete values[key] })
  })
  return values
}

it('distinguishes tabs on the same page and keeps the newest actions without file logging', async () => {
  const settings = {engaged: false, onClickEvents: false, onInputChanges: false, observedDomains: 'example.test',
    actionsHistoryLimit: 3}
  const {chrome, context} = startWorker({observatron: settings})
  await runInContext('optionsReady', context)
  const values = mockActionsHistorySession(chrome, 10_000)
  const handle = chrome.runtime.onMessage.addListener.mock.calls[0][0]
  const page = 'https://example.test/form'
  const frameUrl = 'https://sub.example.test/frame'
  const sender = {tab: {id: 1, url: page}, url: page, frameId: 0}
  const record = (entries, source = sender) => new Promise(resolve => handle({method: 'recordPageActions', entries}, source, resolve))
  const read = () => new Promise(resolve => handle({method: 'readActionsHistory'},
    {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}, resolve))

  await Promise.all([
    record([{kind: 'click', url: page, time: 10, selectors: ['#submit']}]),
    record([{kind: 'resize', url: page, time: 30, width: 640, height: 480},
      {kind: 'input', url: page, time: 20, tabId: 999, value: 'secret', selectors: ['#email']}]),
    record([{kind: 'double-click', url: frameUrl, time: 40, selectors: ['#target']}],
      {tab: {id: 2, url: page}, frameId: 3, url: frameUrl}),
    record([{kind: 'click', url: 'https://unobserved.test/', time: 50}],
      {tab: {id: 3, url: 'https://unobserved.test/'}, frameId: 0, url: 'https://unobserved.test/'})
  ])

  expect((await read()).entries).toEqual([
    {tabId: 2, kind: 'double-click', pageUrl: page, frameUrl, frameId: 3, time: 40, selectors: ['#target']},
    {tabId: 1, kind: 'resize', pageUrl: page, time: 30, width: 640, height: 480},
    {tabId: 1, kind: 'input', pageUrl: page, time: 20, selectors: ['#email']}
  ])
  expect(chrome.storage.session.getKeys).toHaveBeenCalledTimes(1)
  expect(chrome.downloads.download).not.toHaveBeenCalled()

  const changeSettings = chrome.storage.onChanged.addListener.mock.calls[0][0]
  const lower = {...settings, actionsHistoryLimit: 1}
  changeSettings({observatron: {oldValue: settings, newValue: lower}}, 'local')
  await vi.waitFor(async () => expect((await read()).entries.map(action => action.time)).toEqual([40]))
  changeSettings({observatron: {oldValue: lower, newValue: {...lower, actionsHistoryLimit: 0}}}, 'local')
  await record([{kind: 'click', url: page, time: 60}])
  await vi.waitFor(() => expect(Object.keys(values)).toHaveLength(0))
  expect((await read()).total).toBe(0)
})

it('records one final change per commit, strips sensitive values and syncs the safe data', async () => {
  const page = 'https://example.test/form'
  const settings = {observedDomains: 'example.test', captureActionInputValues: true}
  const {chrome, context} = startWorker({observatron: settings})
  await runInContext('optionsReady', context)
  mockActionsHistorySession(chrome, 25_000)
  const record = vi.fn()
  const target = {since: 0}
  context.observatronSync = {target: () => target, record}

  const form = document.createElement('form')
  form.innerHTML = '<input id="subject"><input id="password" type="password"><input id="agree" type="checkbox">'
  document.body.append(form)
  try {
    const listeners = new Map()
    const storageListeners = []
    let sent = Promise.resolve()
    const pageContext = createContext({
      window: {addEventListener: (name, handler) => listeners.set(name, handler)},
      location: {href: page}, performance: {timeOrigin: 0}, setTimeout, clearTimeout,
      elementCssSelector: field => `#${field.id}`,
      chrome: {storage: {local: {get: async () => ({observatron: settings})},
        onChanged: {addListener: handler => storageListeners.push(handler)}},
      runtime: {sendMessage: ({entries}) => (sent = context.recordActionsHistory(entries,
        {tab: {id: 42, url: page}, url: page, frameId: 0}))}}
    })
    runInContext(pageActionsSource, pageContext)
    await Promise.resolve()
    let timeStamp = 0
    const send = (name, element) => listeners.get(name)({isTrusted: true, timeStamp: ++timeStamp,
      relatedTarget: null, composedPath: () => [element]})
    const [subject, password, agree] = form.elements
    send('focusout', subject)
    subject.value = 'Test input'
    send('input', subject)
    send('change', subject)
    send('focusout', subject)
    password.value = 'sample secret'
    send('input', password)
    send('focusout', password)
    agree.checked = false
    send('change', agree)
    send('pagehide', form)
    await sent

    const history = await context.readActionsHistory(0)
    expect(history.entries.filter(event => event.kind === 'input-change').map(({selectors, input}) => [selectors[0], input])).toEqual([
      ['#agree', {state: 'retained', value: false}], ['#password', {state: 'omitted'}],
      ['#subject', {state: 'retained', value: 'Test input', truncated: false}]
    ])
    expect(record).toHaveBeenCalledWith('action', expect.objectContaining({kind: 'input-change', tabId: 42,
      input: {state: 'retained', value: 'Test input', truncated: false}}), expect.objectContaining({tabId: 42}), target)
    expect(JSON.stringify(record.mock.calls)).not.toContain('sample secret')

    const disabled = {...settings, captureActionInputValues: false}
    storageListeners[0]({observatron: {newValue: disabled}}, 'local')
    chrome.storage.onChanged.addListener.mock.calls[0][0]({observatron: {oldValue: settings, newValue: disabled}}, 'local')
    subject.value = ''
    send('input', subject)
    send('focusout', subject)
    send('pagehide', form)
    await sent
    expect((await context.readActionsHistory(0)).entries[0].input).toEqual({state: 'disabled'})
  } finally {
    form.remove()
  }
})

it('adapts automatic retention to shared session storage pressure and resumes after worker restart', async () => {
  const settings = {observatron: {engaged: false, observedDomains: 'example.test'}}
  const {chrome, context} = startWorker(settings)
  await runInContext('optionsReady', context)
  const values = mockActionsHistorySession(chrome, 14_000)
  const page = 'https://example.test/'
  const sender = {tab: {id: 1, url: page}, url: page, frameId: 0}
  const actions = Array.from({length: 70}, (_, time) => ({time, kind: 'click', url: page, selectors: ['#submit']}))
  await context.recordActionsHistory(actions, sender)
  const before = await context.readActionsHistory(0, true)
  expect(before.total).toBe(70)
  expect(before.estimatedCapacity).toBeGreaterThan(70)
  const newest = await context.readActionsHistory(0)
  expect(newest.entries).toHaveLength(50)
  expect(newest.entries[0].time).toBe(69)
  expect(newest.olderOffset).toBe(50)
  expect((await context.readActionsHistory(50)).entries.at(-1).time).toBe(0)

  const report = 'x'.repeat(12_600 - before.used + 500)
  await chrome.storage.session.set({report})
  const onChange = chrome.storage.onChanged.addListener.mock.calls[0][0]
  onChange({report: {newValue: report}}, 'session')
  await vi.waitFor(async () => expect((await context.readActionsHistory(0, true)).total).toBeLessThan(before.total))
  const after = await context.readActionsHistory(0, true)
  expect(after.used).toBeLessThanOrEqual(12_600)
  expect(after.estimatedCapacity).toBeLessThan(before.estimatedCapacity)
  expect(values.report).toBe(report)
  const resumed = startWorker(settings)
  await runInContext('optionsReady', resumed.context)
  mockActionsHistorySession(resumed.chrome, 14_000, values)
  expect(await resumed.context.readActionsHistory(0, true)).toEqual(after)
  await resumed.context.recordActionsHistory([{kind: 'input', url: page, time: 70}], sender)
  expect((await resumed.context.readActionsHistory(0)).entries[0].time).toBe(70)
})

it('keeps notes in the collection when event-file downloads are disabled', async () => {
  const sessionId = 'current-session'
  const storage = {observatron_sessions: [{id: sessionId, serverSync: {sessionId, saveEventFiles: false}}]}
  const {chrome, context} = startWorker(storage)
  const sessionEdit = vi.fn()
  context.observatronSync = {sessionEdit, restore: vi.fn(), tab: vi.fn()}
  await runInContext('optionsReady', context)

  await runInContext('saveNoteFromMessage("A server-only note")', context)
  runInContext('downloadAsLog("navigation", {url: "https://example.com/"})', context)
  expect(chrome.downloads.download).not.toHaveBeenCalled()
  expect(storage.observatron_notes).toMatchObject([{text: 'A server-only note', sessionId}])

  await runInContext('setSessionEventFiles({sessionId: "current-session", saveEventFiles: true})', context)
  expect(sessionEdit).toHaveBeenCalledWith(expect.objectContaining({serverSync: {sessionId, saveEventFiles: true}}))
  runInContext('downloadAsLog("navigation", {url: "https://example.com/"})', context)
  expect(chrome.downloads.download).toHaveBeenCalledWith(expect.objectContaining({filename: expect.stringMatching(/navigation\.json$/)}), expect.any(Function))
})

it('keeps each charter with its session and tags notes with the current session after restart', async () => {
  const storage = {observatron: {engaged: false}, observatron_notes: []}
  const first = startWorker(storage)
  first.context.navigator = {userAgentData: {getHighEntropyValues: vi.fn().mockResolvedValue({
    fullVersionList: [{brand: 'Google Chrome', version: '145.0.12.34'}]
  })}}
  first.chrome.runtime.getPlatformInfo = vi.fn().mockResolvedValue({os: 'win'})
  const send = ({chrome}, request) => new Promise(resolve => chrome.runtime.onMessage.addListener.mock.calls[0][0](
    request, {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}, resolve))
  const {sessions: [firstSession]} = await send(first, {
    method: 'startSession', label: 'Checkout', charter: 'Initial charter', applicationEnvironment: ' Staging ', applicationBuild: 'v12'
  })
  expect(firstSession.environment).toEqual({browser: 'Google Chrome', browserVersion: '145.0.12.34', os: 'Windows',
    applicationEnvironment: 'Staging', applicationBuild: 'v12'})
  const {sessions: [, activeSession]} = await send(first, {method: 'startSession', label: 'Search', charter: 'Review search'})
  const restarted = startWorker(storage)
  expect(await send(restarted, {method: 'editSessionCharter', sessionId: firstSession.id, charter: 'Updated checkout charter', applicationBuild: 'v13'}))
    .toMatchObject({success: true, sessions: [{...firstSession, charter: 'Updated checkout charter',
      environment: {...firstSession.environment, applicationBuild: 'v13'}}, activeSession]})

  expect(await send(restarted, {method: 'saveNote', noteText: 'Saved in the search session'})).toMatchObject({success: true})
  expect(storage.observatron_notes).toMatchObject([{text: 'Saved in the search session', sessionId: activeSession.id}])
  expect(restarted.chrome.downloads.download).toHaveBeenCalledWith(
    expect.objectContaining({filename: expect.stringContaining(`${activeSession.startDate}-${activeSession.name}/`)}),
    expect.any(Function)
  )
})

it('attaches the selected event count or time range across tabs and keeps the note if the attachment exceeds storage', async () => {
  const storage = {observatron: {observedDomains: 'example.test'}, observatron_notes: []}
  const {chrome, context} = startWorker(storage)
  await runInContext('optionsReady', context)
  mockActionsHistorySession(chrome, 10_000)
  chrome.storage.local.get.mockImplementation(async () => JSON.parse(JSON.stringify(storage)))
  const page = 'https://example.test/first'
  const otherPage = 'https://example.test/second'
  const time = Date.now() - 2000
  const timestamp = delta => new Date(time + delta).toISOString()
  await context.recordActionsHistory([
    {kind: 'scroll', time: time - 60_000, url: page, x: 0, y: 900},
    {kind: 'input', time, url: page, selectors: ['#email'], value: 'private input'}
  ], {tab: {id: 1, url: page}, frameId: 0, url: page})
  await context.recordActionsHistory([{kind: 'click', time: time + 100, url: otherPage, selectors: ['#send']}],
    {tab: {id: 2, url: otherPage}, frameId: 0, url: otherPage})
  await chrome.storage.session.set({'observatron-capture:2': {
    traffic: {items: [{rule: {name: 'Fixture match'}, traffic: {time: timestamp(200), method: 'POST', direction: 'Response',
      resource: 'https://example.test/api', pageUrl: otherPage}, excerpt: {found: 'private response text'}}]},
    console: {recentAutoNotes: [{source: 'console', time: time + 300, label: 'console.warn', detail: 'Fixture warning'}]}
  }})
  const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
  const save = recentActivity => new Promise(resolve => onMessage({method: 'saveNote', noteText: '! Recent activity', recentActivity},
    {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}, resolve))
  expect(await save({mode: 'events', amount: 2, sources: ['traffic', 'user']})).toMatchObject({success: true, attachmentErrors: []})
  const [note] = storage.observatron_notes
  expect(note.recentActivity.events).toMatchObject([
    {source: 'user', tabId: 2, kind: 'click', pageUrl: otherPage, selectors: ['#send']},
    {source: 'traffic', resourceUrl: 'https://example.test/api'}
  ])
  expect(await save({mode: 'time', amount: 0.5, sources: ['user', 'console']})).toMatchObject({success: true, attachmentErrors: []})
  const snapshot = storage.observatron_notes.at(-1).recentActivity
  expect(snapshot.events.map(event => event.kind || event.label)).toEqual(['input', 'click', 'console.warn'])
  const copy = JSON.parse(decodeURIComponent(chrome.downloads.download.mock.lastCall[0].url.split(',')[1]))
  expect(copy.recentActivity).toEqual(snapshot)
  expect(JSON.stringify(storage.observatron_notes)).not.toContain('private')

  chrome.storage.local.set.mockRejectedValueOnce(new Error('QUOTA_BYTES exceeded'))
  expect(await save({mode: 'events', amount: 2, sources: ['user']})).toMatchObject({success: true,
    attachmentErrors: [expect.stringContaining('exceeded the available note storage')]})
  expect(storage.observatron_notes).toHaveLength(3)
  expect(storage.observatron_notes.at(-1).recentActivity).toBeUndefined()
  expect(chrome.downloads.download).toHaveBeenCalledTimes(3)
})

it('saves a note with separate source and resource URLs without using the screenshot target URL', async () => {
  const storage = {observatron: {engaged: false}, observatron_notes: []}
  const {chrome, context} = startWorker(storage)
  await runInContext('optionsReady', context)
  const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
  const notePageUrl = 'https://example.test/checkout?stage=2#delivery'
  const noteResourceUrl = 'https://cdn.example.test/stock?area=west'
  const metadata = {findingSource: 'network-errors', observedAt: '2026-11-29T13:00:00.000Z', viewport: {width: 768, height: 600}, zoom: 1.25}
  const result = await new Promise(resolve => onMessage({
    method: 'saveNote', noteText: 'Stock check failed',
    pageUrl: 'https://example.test/another-page', notePageUrl, noteResourceUrl, metadata
  }, {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}, resolve))

  expect(result).toMatchObject({success: true})
  expect(storage.observatron_notes).toMatchObject([{
    text: 'Stock check failed', pageUrl: notePageUrl, resourceUrl: noteResourceUrl, ...metadata
  }])
  expect(decodeURIComponent(chrome.downloads.download.mock.calls[0][0].url)).toContain(notePageUrl)
  expect(decodeURIComponent(chrome.downloads.download.mock.calls[0][0].url)).toContain(metadata.observedAt)
})

it('changes the type of an open note while preserving the note and its attachments', async () => {
  const open = {id: '1', type: 'bug', status: 'open', text: 'Original text', screenshots: ['capture.png']}
  const closed = {id: '2', type: 'todo', status: 'closed', text: 'Closed note'}
  const storage = {observatron: {engaged: false}, observatron_notes: [{...open}, {...closed}]}
  const {chrome, context} = startWorker(storage)
  await runInContext('optionsReady', context)
  const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
  const panel = {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}
  const edit = (noteId, noteType, customType = false) => new Promise(resolve => {
    expect(onMessage({method: 'changeNoteType', noteId, noteType, customType}, panel, resolve)).toBe(true)
  })

  expect(await edit('1', 'question')).toEqual({success: true})
  expect(storage.observatron_notes[0]).toEqual({...open, type: 'question'})
  expect(await edit('1', 'task[]', true)).toEqual({success: true})
  expect(storage.observatron_notes[0]).toEqual({...open, type: 'task[]'})
  expect(await edit('2', 'bug')).toEqual({error: 'Open the note before changing its type.'})
  expect(storage.observatron_notes[1]).toEqual(closed)
  expect(await edit('1', 'note')).toEqual({success: true})
  expect(storage.observatron_notes[0]).toEqual({...open, type: 'note', status: 'closed'})
})

it('serializes edits to saved traffic rules from multiple extension pages', async () => {
  const storage = {observatron: {engaged: false}}
  const {chrome, context} = startWorker(storage)
  chrome.storage.local.get.mockImplementation(async () => ({...storage}))
  await runInContext('optionsReady', context)
  const onMessage = chrome.runtime.onMessage.addListener.mock.calls[0][0]
  const panel = {url: chrome.runtime.getURL('sidepanel/sidepanel.html')}
  const optionsPage = {url: chrome.runtime.getURL('options/options_page.html')}
  const checkout = {name: 'Checkout', text: 'synthetic-cart'}
  const search = {name: 'Search', text: 'synthetic-query'}
  const pattern = {...search, mode: 'regex'}
  const padded = {name: 'Spaces', text: '  '}
  const change = (sender, action, rules) => new Promise(resolve => {
    expect(onMessage({method: 'changeSavedTrafficRules', action, rules}, sender, resolve)).toBe(true)
  })

  const results = await Promise.all([
    change(panel, 'add', [checkout]),
    change(optionsPage, 'add', [search, checkout, pattern, padded])
  ])
  expect(results).toEqual([{success: true}, {success: true}])
  expect(storage.observatronTrafficRules).toEqual([checkout, search, pattern, padded])

  expect(await change(optionsPage, 'remove', [checkout])).toEqual({success: true})
  expect(await change(optionsPage, 'remove', [pattern])).toEqual({success: true})
  expect(storage.observatronTrafficRules).toEqual([search, padded])
  expect(storage.observatron).toEqual({engaged: false})
})
