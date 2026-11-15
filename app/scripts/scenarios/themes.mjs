// Every theme over the same window: an agent waiting for approval, a run of tools, a terminal.
// Run by name: npm run check -- themes
import { workspace as ws } from '../check.mjs'
import { THEMES, themeById } from '../../src/shared/themes.ts'

export const manual = true

export const workspace = (cwd) =>
  ws(
    [
      { name: 'yagura', branch: 'main', tabs: [['agent', 'term']] },
      { name: 'api', branch: 'main', tabs: [['agent']] },
    ],
    {},
    cwd,
  )

export default async ({ page, assert, shot, send, wait, config }) => {
  const now = Date.now()
  await send({ id: 'p2', ev: 'user', text: 'Replace the custom drop-down with a native <select>', notes: [], reviews: [], images: [] })
  await send({ id: 'p2', ev: 'summary', text: 'Native select picker' })
  await send({ id: 'p2', ev: 'text', text: 'Chromium 156 supports `appearance: base-select`. Reading the **current** component first.', sub: null })
  await send({ id: 'p2', ev: 'tool_use', toolUseId: 'r1', name: 'Read', sub: null, at: now - 9000, input: { file_path: 'src/components/Select.vue' } })
  await send({ id: 'p2', ev: 'tool_result', toolUseId: 'r1', text: 'a\n'.repeat(40), images: [], isError: false, sub: null })
  await send({ id: 'p2', ev: 'tool_use', toolUseId: 'e1', name: 'Edit', sub: null, at: now - 6000, input: { file_path: 'src/style.css', old_string: 'a\nb', new_string: 'a\nc\nd' } })
  await send({ id: 'p2', ev: 'tool_result', toolUseId: 'e1', text: 'ok', images: [], isError: false, sub: null })
  await send({ id: 'p2', ev: 'tool_use', toolUseId: 'b1', name: 'Bash', sub: null, input: { command: 'npm run check -- settings' } })
  await send({ id: 'p2', ev: 'permission', reqId: 'q1', tool: 'Bash', input: { command: 'npm run check -- settings' }, reason: null, toolUseId: 'b1', fromSub: false })
  await send({ id: 'p6', ev: 'user', text: 'Per-key rate limit', notes: [], reviews: [], images: [] })
  await send({ id: 'p6', ev: 'tool_use', toolUseId: 'x1', name: 'Bash', sub: null, at: now - 4000, input: { command: 'go test ./...' } })
  await page.locator(".term").first().click()
  await page.keyboard.type("printf '\\e[31mred \\e[32mgreen \\e[33myellow \\e[34mblue \\e[35mmagenta \\e[36mcyan \\e[90mgrey\\e[0m\\n'\n")
  await wait(600)

  for (const t of THEMES) {
    await page.keyboard.press('Escape')
    await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
    await page.locator('dialog .themes label', { hasText: t.name }).click()
    assert.equal(themeById(config().theme).id, t.id)
    await page.keyboard.press('Escape')
    await wait(300)
    await shot(t.id)
  }
}
