import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {runInNewContext} from 'node:vm'
import {afterEach, expect, it, vi} from 'vitest'

const chromePath = resolve(dirname(fileURLToPath(import.meta.url)), '../../chrome')
const markup = readFileSync(resolve(chromePath, 'sidepanel/sidepanel.html'), 'utf8')
const script = readFileSync(resolve(chromePath, 'sidepanel/ai_prompts.js'), 'utf8')
const sessionUtilities = readFileSync(resolve(chromePath, 'javascript/filenames.js'), 'utf8')
const firstUrl = 'https://shop.example.test/cart?coupon=trial#delivery'

async function openPrompts() {
  document.body.innerHTML = markup
  const clipboard = vi.fn().mockResolvedValue(undefined)
  const savedSessions = vi.fn().mockResolvedValue({observatron_sessions: [{charter: 'First line\nSecond line'}]})
  const activeTab = vi.fn().mockResolvedValue({url: firstUrl})
  const context = {
    document, URL, navigator: {clipboard: {writeText: clipboard}},
    shownPanelTab: {url: firstUrl}, knownSessions: [{charter: 'First line\nSecond line'}],
    getPanelTab: activeTab,
    chrome: {runtime: {getURL: path => path}, storage: {local: {get: savedSessions}}},
    fetch: vi.fn(async path => ({ok: true, text: async () => readFileSync(resolve(chromePath, path), 'utf8')}))
  }
  const prompts = runInNewContext(`${sessionUtilities}\n${script}\naiPrompts`, context)
  await prompts.load()
  const cards = [...document.querySelectorAll('.ai-prompt')].map(card => ({
    title: card.querySelector('h2'),
    details: card.querySelector('details'),
    source: card.querySelector('.ai-prompt-source'),
    preview: card.querySelector('pre'),
    status: card.querySelector('.ai-prompt-status'),
    overrides: card.querySelector('.ai-prompt-overrides'),
    copy: card.querySelector('.ai-prompt-copy'),
    reset: card.querySelector('.ai-prompt-reset'),
    domain: card.querySelector('input'),
    url: card.querySelectorAll('input')[1],
    sessionName: card.querySelectorAll('input')[2],
    charter: card.querySelector('textarea')
  }))
  return {cards, clipboard, savedSessions, activeTab, context, prompts}
}

function edit(input, value) {
  input.value = value
  input.dispatchEvent(new Event('input', {bubbles: true}))
}

async function copy(card) {
  card.copy.click()
  await vi.waitFor(() => expect(card.copy.hasAttribute('aria-disabled')).toBe(false))
}

afterEach(() => { document.body.replaceChildren() })

it('loads the session prompts first and previews all nine Markdown templates', async () => {
  const {cards, clipboard} = await openPrompts()
  expect(cards.map(card => card.title.textContent)).toEqual([
    'Start a new session', 'Finish exploratory session', 'Exploratory testing', 'Adversarial exploratory testing', 'Focused feature testing',
    'Reconnaissance', 'Specification-based testing', 'Human–AI pair testing', 'Testing coach'
  ])
  for (const card of cards.slice(1)) {
    expect(card.preview.textContent).toContain('[SESSION CHARTER]')
    expect(card.preview.textContent).toContain('attachmentIds')
    expect(card.preview.textContent).not.toContain('summary:')
  }
  for (const card of cards.slice(2, -1)) {
    expect(card.preview.textContent).toContain('open for the entire test session')
  }
  expect(cards.slice(0, 2).every(card => card.source.hidden)).toBe(true)
  const trowserPrompts = ['ExploratoryTesting', 'Focused', 'Reconnaissance', 'SpecificationBasedTesting', 'PairTesting', 'Coach']
  const adversarial = cards[3]
  expect(adversarial.source.hidden).toBe(false)
  const browserbase = 'https://github.com/browserbase/skills/blob/main/skills/ui-test/SKILL.md'
  expect(adversarial.source.querySelector('a').href).toBe(browserbase)
  const trowserCards = cards.slice(2).filter(card => card !== adversarial)
  for (const [index, card] of trowserCards.entries()) {
    expect(card.source.hidden).toBe(false)
    const link = card.source.querySelector('a')
    expect(link.textContent).toContain('Adapted from TrowserKit')
    expect(link.href).toBe(`https://github.com/Trowser/Trowser/blob/main/trowserkit/LLM_Prompt_${trowserPrompts[index]}.txt`)
  }
  const card = cards[2]
  expect(card.details.open).toBe(false)
  expect(card.domain.value).toBe('shop.example.test')
  expect(card.url.value).toBe(firstUrl)
  expect(card.charter.value).toBe('First line\nSecond line')
  await copy(card)
  card.details.open = true
  await copy(card)
  const [copied] = clipboard.mock.calls[0]
  expect(copied).toContain(`Start at ${firstUrl} on shop.example.test.`)
  expect(copied).toContain('First line\nSecond line')
  expect(copied).not.toContain('title:')
  expect(copied).not.toContain('source_url:')
  expect(copied).not.toContain('source_description:')
  expect(clipboard.mock.calls[1][0]).toBe(copied)

  await copy(cards[1])
  expect(clipboard.mock.lastCall[0]).toContain(`Use ${firstUrl} on shop.example.test as context.`)
  expect(clipboard.mock.lastCall[0]).toContain('First line\nSecond line')
  expect(clipboard.mock.lastCall[0]).toContain('Ideas for the next session')

  await copy(adversarial)
  expect(clipboard.mock.lastCall[0]).toContain(`Start at ${firstUrl} on shop.example.test.`)
  expect(clipboard.mock.lastCall[0]).toContain('First line\nSecond line')
  expect(clipboard.mock.lastCall[0]).toContain(browserbase)
})

it('copies a supplied new session name once and leaves the placeholder when no name is set', async () => {
  const {cards, clipboard} = await openPrompts()
  const [start, finish] = cards
  expect(start.sessionName.value).toBe('')
  await copy(start)
  expect(clipboard.mock.lastCall[0]).toContain('[SESSION NAME]')
  expect(start.status.textContent).toMatch(/left as placeholders/)

  edit(start.sessionName, 'Checkout testing')
  await copy(finish)
  expect(start.sessionName.value).toBe('Checkout testing')
  await copy(start)
  const [text] = clipboard.mock.lastCall
  expect(text).toContain('Checkout testing')
  expect(text).toContain(firstUrl)
  expect(text).not.toContain('[SESSION NAME]')
  expect(text).toContain('end_session')
  expect(text).toContain('start_session')
  expect(start.sessionName.value).toBe('')
})

it('uses shared overrides when another prompt is copied and clears them after success', async () => {
  const {cards, clipboard, activeTab, savedSessions, context, prompts} = await openPrompts()
  const card = cards[2]
  const second = cards.find(card => card.title.textContent === 'Focused feature testing')
  const nextUrl = 'https://next.example.test/order?q=$&section=main#address'
  card.details.open = true
  edit(card.domain, 'override.example')
  edit(card.charter, '')
  card.details.open = false
  context.shownPanelTab = {url: nextUrl}
  activeTab.mockResolvedValue(context.shownPanelTab)
  context.knownSessions = [{charter: 'Updated saved charter'}]
  savedSessions.mockResolvedValue({observatron_sessions: context.knownSessions})
  prompts.refreshFields()
  expect(card.overrides.hidden).toBe(false)
  expect(card.url.value).toBe(nextUrl)
  expect(card.charter.value).toBe('')
  expect(second.domain.value).toBe('override.example')
  expect(second.charter.value).toBe('')
  expect(second.overrides.hidden).toBe(false)

  clipboard.mockRejectedValueOnce(new Error('Clipboard denied'))
  await copy(second)
  expect(second.status.textContent).toMatch(/could not copy/i)
  expect(card.overrides.hidden).toBe(false)
  await copy(second)
  expect(clipboard.mock.lastCall[0]).toContain(`Begin at ${nextUrl} on override.example.`)
  expect(clipboard.mock.lastCall[0]).not.toContain('Updated saved charter')
  expect(card.overrides.hidden).toBe(true)
  expect(second.overrides.hidden).toBe(true)
  expect(card.domain.value).toBe('next.example.test')
  expect(card.charter.value).toBe('Updated saved charter')
  await copy(card)
  expect(clipboard.mock.lastCall[0]).toContain('on next.example.test')
  expect(clipboard.mock.lastCall[0]).toContain('Updated saved charter')
  expect(context.knownSessions).toEqual([{charter: 'Updated saved charter'}])
})

it('resets fields before copying and leaves unresolved page fields in the template', async () => {
  const {cards, clipboard, activeTab, savedSessions} = await openPrompts()
  const card = cards[2]
  card.details.open = true
  edit(card.url, 'https://override.example/')
  card.reset.click()
  expect(card.url.value).toBe(firstUrl)
  expect(card.reset.disabled).toBe(true)
  activeTab.mockResolvedValue({url: 'chrome://newtab/'})
  savedSessions.mockResolvedValue({observatron_sessions: [{charter: 'Older charter'}, {charter: ''}]})
  await copy(card)
  expect(clipboard.mock.lastCall[0]).toContain('Start at [CURRENT URL] on [CURRENT DOMAIN].')
  expect(clipboard.mock.lastCall[0]).toContain('No session charter set.')
  expect(clipboard.mock.lastCall[0]).not.toContain('Older charter')
  expect(card.status.textContent).toMatch(/left as placeholders/)
})
