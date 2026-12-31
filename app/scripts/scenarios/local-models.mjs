// This machine's own models (Ollama's) in the model menu and in Settings: a group of their own after
// Claude's, gone when Ollama is; a conversation does not move between the two.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'a', tabs: [['agent']] }], { folded: true }, cwd)

const CLAUDE = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks' },
]
const LOCAL = [
  { value: 'ollama:llama3.3:70b', displayName: 'llama3.3:70b', description: '70.6B parameters · 42.5 GB' },
  { value: 'ollama:qwen3:30b', displayName: 'qwen3:30b', description: '30.5B parameters · 18.6 GB' },
]

export default async ({ page, assert, shot, send, wait }) => {
  // A new agent: the one the workspace comes with is a conversation already.
  const kept = await page.locator('.pane[data-pane]').first().getAttribute('data-pane')
  await page.locator('.tabbar .add').click()
  await wait(300)
  await page.keyboard.press('Enter')
  await wait(400)
  const id = await page.evaluate((k) => [...document.querySelectorAll('.pane[data-pane]')].map((p) => p.dataset.pane).find((p) => p !== k), kept)
  assert.ok(id, '新しいタブが開く')
  const foot = page.locator(`.pane[data-pane="${id}"] .foot`)
  const chip = foot.locator('.chip', { hasText: 'Model' })
  const mode = foot.locator('.chip', { hasText: 'Permissions' })
  const label = async () => (await chip.innerText()).replace(/\s+/g, ' ').trim()
  const titles = () => page.locator('.menu .menu-title').allTextContents()

  await send({ ev: 'models', id: '', list: CLAUDE })
  await wait(200)
  await chip.click()
  assert.deepEqual(await titles(), ['Model'], 'Ollama が動いていなければ組ごと出ない')

  // Ollama comes up while the menu is open.
  await send({ ev: 'local_models', id: '', list: LOCAL })
  await wait(200)
  assert.deepEqual(await titles(), ['Model', 'Local (Ollama)'])
  assert.equal(await page.locator('.menu .item').count(), 4)
  await shot('menu')

  // Up to Auto, which a local model cannot use.
  await page.keyboard.press('Escape')
  for (let i = 0; i < 3; i++) await mode.click()
  assert.match(await mode.innerText(), /Auto/)
  await chip.click()

  // With the keyboard, from Claude's into the local ones.
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await wait(200)
  assert.equal(await label(), 'Model qwen3:30b')

  assert.match(await mode.innerText(), /Ask first/, 'Auto は確認してからに変わる')
  for (let i = 0; i < 3; i++) await mode.click()
  assert.match(await mode.innerText(), /Ask first/, '切り替えても Auto は出てこない')

  // Once something is said, Claude's are for a new tab only; another local one is fine.
  await send({ ev: 'init', id, sessionId: 's', model: 'ollama:qwen3:30b', cwd: '/', mode: 'default', apiKeySource: 'none' })
  await send({ ev: 'user', id, text: 'hello', notes: [], reviews: [], images: [] })
  await wait(200)
  await chip.click()
  assert.equal(await page.locator('.menu .item.off').count(), 2)
  await shot('menu-in-conversation')
  await page.locator('.menu .item', { hasText: 'Sonnet 5.5' }).click()
  await wait(200)
  assert.equal(await label(), 'Model qwen3:30b', '会話の途中で Claude には移らない')
  await shot('refused')
  await chip.click()
  await page.locator('.menu .item', { hasText: 'llama3.3:70b' }).click()
  await wait(200)
  assert.equal(await label(), 'Model llama3.3:70b')

  // Settings: the default for new agents can be one of them.
  await page.locator('[title^="Settings"]').first().click()
  await wait(400)
  const select = page.locator('label', { hasText: 'Agent model' }).locator('select')
  assert.deepEqual(await select.locator('optgroup option').allTextContents(), ['llama3.3:70b', 'qwen3:30b'])
}
