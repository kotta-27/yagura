// Edits show their change under them from the start, as Claude Code does: with the file's
// line numbers once the edit reports its hunks, cut short when long, folded with a click.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, send, wait, shot }) => {
  const pane = page.locator('.agent:visible')
  await send({ ev: 'user', text: 'Rename the handler', notes: [], reviews: [], images: [] })
  await send({ ev: 'tool_use', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/src/app.ts', old_string: 'function old() {', new_string: 'function handle() {' }, sub: null })
  await wait(200)
  assert.equal(await pane.locator('.tool .diff').count(), 1, '結果を待たずに差分が見える')
  await send({ ev: 'tool_result', toolUseId: 'e1', text: 'The file has been updated.', images: [], isError: false, sub: null })
  await send({ ev: 'patch', toolUseId: 'e1', created: false, hunks: [{ oldStart: 40, oldLines: 5, newStart: 40, newLines: 5, lines: [' import x', ' ', '-function old() {', '+function handle() {', '   return 1'] }] })
  const long = Array.from({ length: 30 }, (_, i) => `+line ${i + 1}`)
  await send({ ev: 'tool_use', toolUseId: 'w1', name: 'Write', input: { file_path: '/w/src/new.ts', content: long.map((l) => l.slice(1)).join('\n') }, sub: null })
  await send({ ev: 'tool_result', toolUseId: 'w1', text: 'File created', images: [], isError: false, sub: null })
  await send({ ev: 'patch', toolUseId: 'w1', created: true, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 30, lines: long }] })
  await send({ ev: 'tool_use', toolUseId: 'r1', name: 'Read', input: { file_path: '/w/src/app.ts' }, sub: null })
  await send({ ev: 'tool_result', toolUseId: 'r1', text: 'x', images: [], isError: false, sub: null })
  await wait(300)

  const first = pane.locator('.tool').first()
  const nums = await first.locator('.diff .num').allTextContents()
  assert.deepEqual(nums, ['40', '41', '42', '42', '43'], 'ファイルの行番号（消した行は元の番号）')
  assert.match(await first.locator('.line').innerText(), /\+1\s*−1/)
  assert.match(await pane.locator('.tool').nth(1).locator('.more').innerText(), /Show 10 more lines/, '長いと 20 行で切る')
  assert.equal(await pane.locator('.tool').nth(2).locator('.detail').count(), 0, '読むだけの呼び出しは閉じたまま')
  await shot('diffs')
  await first.locator('.line').click()
  await wait(100)
  assert.equal(await first.locator('.diff').count(), 0, 'クリックで畳める')
}
