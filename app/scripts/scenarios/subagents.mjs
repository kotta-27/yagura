// Subagents as the agent pane shows them: in parallel, nested, waiting for approval,
// in the background, failed. The events are made up; nothing is sent to Claude.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], { folded: true }, cwd)

/** Sends the events of a turn with several subagents (also used by `npm run sandbox -- subagents`). */
export async function setup({ send }) {
  const now = Date.now()
  const use = (toolUseId, name, input, sub, ago) => send({ ev: 'tool_use', toolUseId, name, input, sub, at: now - ago * 1000 })
  const res = (toolUseId, text, sub, ago, isError = false) => send({ ev: 'tool_result', toolUseId, text, images: [], isError, sub, at: now - ago * 1000 })
  await send({ ev: 'user', text: '認証まわりを調べて移行計画を立てて', notes: [], reviews: [], images: [] })
  await send({ ev: 'text', text: '並列で調べます。', sub: null })
  await use('A', 'Agent', { subagent_type: 'Explore', description: '認証まわりの呼び出し元を探す', prompt: 'useAuth を呼んでいる場所をすべて挙げて。' }, null, 42)
  await use('B', 'Agent', { subagent_type: 'Explore', description: 'ルーティング定義を調べる', prompt: 'router を調べて' }, null, 42)
  await use('C', 'Agent', { subagent_type: 'Plan', description: '移行手順を設計', prompt: '計画して' }, null, 70)
  await use('D', 'Agent', { subagent_type: 'general-purpose', description: 'テストを流して結果をまとめる', prompt: 'npm test', run_in_background: true }, null, 95)
  await use('E', 'Agent', { subagent_type: 'Explore', description: '古い設定ファイルを探す', prompt: 'x' }, null, 30)
  for (const [id, t, bg] of [['A', 'ta', false], ['B', 'tb', false], ['C', 'tc', false], ['D', 'td', true], ['E', 'te', false]]) await send({ ev: 'task', taskId: t, toolUseId: id, background: bg })
  await use('a1', 'Grep', { pattern: 'useAuth', path: 'src' }, 'A', 40)
  await res('a1', 'src/a.ts\nsrc/b.ts', 'A', 39)
  await send({ ev: 'text', text: '2 ファイルで使われている。中身を読む。', sub: 'A' })
  await use('a3', 'Agent', { subagent_type: 'Explore', description: 'b.ts の依存を追う', prompt: 'b.ts' }, 'A', 20)
  await use('a31', 'Glob', { pattern: 'src/**/*.ts' }, 'a3', 10)
  await send({ ev: 'task_progress', taskId: 'ta', toolUseId: 'A', tokens: 18788, tools: 4, ms: 40000, last: 'Glob' })
  await use('b2', 'Bash', { command: 'rm -rf dist && npm run build' }, 'B', 5)
  await send({ ev: 'permission', reqId: 'r1', tool: 'Bash', input: { command: 'rm -rf dist && npm run build' }, reason: null, toolUseId: 'b2', fromSub: true })
  await send({ ev: 'task_done', taskId: 'tc', toolUseId: 'C', status: 'completed', summary: '## 移行手順\n\n1. `useAuth` を新 API に置き換える\n2. ルーターのガードを差し替える', tokens: 31200, tools: 9, ms: 61000, at: now - 9000 })
  await res('C', '<tools-used-before-summary>Read</tools-used-before-summary>', null, 9)
  await res('D', 'Launched in background', null, 94)
  await res('E', 'Error: subagent failed: rate limited', null, 22, true)
}

export default async (t) => {
  const { page, assert, shot } = t
  await setup(t)
  await t.wait(500)
  const cards = page.locator('.card')
  assert.equal(await page.locator('.scroll > .card').count(), 5, '5 本が 1 本 1 行に分かれる')
  assert.match(await cards.first().locator('.now').innerText(), /Glob/, '入れ子の動きが見える')
  assert.equal(await page.locator('.card.waits .tag.warn').count(), 1, '承認待ちの印')
  assert.match(await page.locator('.approval .from').innerText(), /ルーティング定義を調べる/, '承認の発行元')
  assert.match(await page.locator('.foot .live').innerText(), /subagent 3 本/)
  await shot('closed')
  const scroll = page.locator('.scroll')
  await scroll.getByText('認証まわりの呼び出し元を探す', { exact: true }).click()
  await scroll.getByText('移行手順を設計', { exact: true }).click()
  assert.ok(await page.locator('.report h2').count(), '報告は markdown')
  await shot('open')
}
