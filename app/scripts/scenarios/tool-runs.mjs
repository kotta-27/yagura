// Runs of tool calls fold into one line ("Read 2 files, …"); edits keep their own rows.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], { folded: true }, cwd)

export default async ({ page, assert, shot, send, wait }) => {
  const use = (toolUseId, name, input) => send({ ev: 'tool_use', toolUseId, name, input, sub: null, at: Date.now() })
  const res = (toolUseId, text, isError = false) => send({ ev: 'tool_result', toolUseId, text, images: [], isError, sub: null, at: Date.now() })
  await send({ ev: 'user', text: 'ヘッダの配置を直して', notes: [], reviews: [], images: [] })
  await send({ ev: 'text', text: 'まず関係するファイルを読みます。', sub: null })
  await use('r1', 'Read', { file_path: `${process.cwd()}/src/Sidebar.vue` })
  await res('r1', 'a\nb\nc')
  await use('r2', 'Read', { file_path: `${process.cwd()}/src/TabBar.vue` })
  await res('r2', 'a\nb')
  await use('g1', 'Grep', { pattern: 'trafficLight', path: 'src' })
  await res('g1', 'src/main/index.ts')
  await use('b1', 'Bash', { command: 'npx electron-vite build' })
  await wait(200)
  const line = page.locator('.group .line').first()
  assert.match(await line.innerText(), /Read 2 files, searched for 1 pattern, ran 1 shell command/)
  assert.match(await line.innerText(), /Bash npx electron-vite build/, '実行中のツールが出る')
  assert.equal(await page.locator('.group .spinner').count(), 1)
  await shot('running', { x: 0, y: 0, width: 1100, height: 330 })

  await res('b1', 'error: build failed', true)
  await use('b2', 'Bash', { command: 'npx electron-vite build' })
  await res('b2', '✓ built in 300ms')
  await use('e1', 'Edit', { file_path: `${process.cwd()}/src/Sidebar.vue`, old_string: 'padding: 0 14px;', new_string: 'padding: 0 10px 0 82px;' })
  await res('e1', 'ok')
  await use('r3', 'Read', { file_path: `${process.cwd()}/src/style.css` })
  await res('r3', 'x')
  await send({ ev: 'text', text: '直しました。', sub: null })
  await send({ ev: 'result', ok: true, cost: 0, turns: 3, durationMs: 9000 })
  await wait(200)

  assert.equal(await page.locator('.group').count(), 1, 'まとめは 1 つ')
  assert.match(await line.innerText(), /ran 2 shell commands/)
  assert.match(await line.innerText(), /1 failed/)
  assert.equal(await page.locator('.scroll > .tool').count(), 2, '編集と単独の読み込みは 1 行ずつ')
  await shot('done', { x: 0, y: 0, width: 1100, height: 330 })

  await line.click()
  await wait(150)
  assert.equal(await page.locator('.group .calls .tool').count(), 5, '開くと 5 件')
  await shot('open', { x: 0, y: 0, width: 1100, height: 420 })
}
