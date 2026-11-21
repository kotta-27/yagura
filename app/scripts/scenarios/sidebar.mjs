// What a space's card says its agents are doing: the work, named by a summary, and the step now.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) =>
  ws(
    [
      { name: 'yagura', tabs: [['agent', 'agent'], ['agent']] },
      { name: 'other', tabs: [['web']] },
    ],
    { active: 1 },
    cwd,
  )

export default async ({ page, assert, shot, send, wait }) => {
  const now = Date.now()
  // p2: at work, with a to-do list and a subagent.
  await send({ id: 'p2', ev: 'user', text: '対応して', notes: [], reviews: [], images: [] })
  await send({ id: 'p2', ev: 'summary', text: 'Select をネイティブ化' })
  await send({ id: 'p2', ev: 'tool_use', toolUseId: 't1', name: 'TodoWrite', sub: null, at: now, input: { todos: [
    { content: 'Select.vue を消す', activeForm: 'Select.vue を消しています', status: 'completed' },
    { content: 'base-select の CSS を書く', activeForm: 'base-select の CSS を書いています', status: 'in_progress' },
    { content: 'シナリオを直す', activeForm: 'シナリオを直しています', status: 'pending' },
  ] } })
  await send({ id: 'p2', ev: 'tool_result', toolUseId: 't1', text: 'ok', images: [], isError: false, sub: null })
  await send({ id: 'p2', ev: 'tool_use', toolUseId: 'A', name: 'Agent', sub: null, at: now - 20000, input: { subagent_type: 'Explore', description: '古い select の使い所を探す' } })
  await send({ id: 'p2', ev: 'tool_use', toolUseId: 'a1', name: 'Grep', sub: 'A', input: { pattern: '<select' } })
  // p3: waiting for approval; no summary yet, so the request shows.
  await send({ id: 'p3', ev: 'user', text: 'テストを流して', notes: [], reviews: [], images: [] })
  await send({ id: 'p3', ev: 'tool_use', toolUseId: 'b1', name: 'Bash', sub: null, input: { command: 'npm test' } })
  await send({ id: 'p3', ev: 'permission', reqId: 'r1', tool: 'Bash', input: { command: 'npm test' }, reason: null, toolUseId: 'b1', fromSub: false })
  // p5 (another tab): finished while nobody looked.
  await send({ id: 'p5', ev: 'user', text: 'README を直して', notes: [], reviews: [], images: [] })
  await send({ id: 'p5', ev: 'summary', text: 'README の更新' })
  await send({ id: 'p5', ev: 'result', ok: true, cost: 0, turns: 2, durationMs: 5000 })
  await wait(400)

  const card = page.locator('nav .space', { hasText: 'yagura' })
  const rows = await card.locator('.sub').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()))
  console.log(rows)
  assert.match(rows[0], /Select をネイティブ化/, '要約で名前が出る')
  assert.match(rows[0], /2\/3 base-select の CSS を書いています/, 'To-do の今の段階')
  assert.match(rows[1], /古い select の使い所を探す.*Grep/, 'subagent はその下')
  assert.match(rows[2], /テストを流して.*Needs approval: Bash npm test/, '要約がなければ依頼文、承認待ち')
  assert.match(rows[3], /README の更新.*Done \(unseen\)/, '見ていない完了')
  await shot('card', { x: 0, y: 0, width: 320, height: 420 })

  // (The scenario's agents start with one request on file, so this is p2's third.)
  // A new request shows at once, in place of the last one's name, until its own name comes.
  await send({ id: 'p2', ev: 'user', text: '全画面にすると開けなくなった', notes: [], reviews: [], images: [] })
  await wait(150)
  const first = () => card.locator('.sub.task').first().innerText()
  assert.match(await first(), /全画面にすると開けなくなった/, '送った直後に依頼文')
  assert.doesNotMatch(await first(), /2\/3/, '前の To-do は消える')
  await send({ id: 'p2', ev: 'summary', text: 'Select をネイティブ化', turn: 2 })
  await wait(100)
  assert.match(await first(), /全画面にすると開けなくなった/, '前の依頼の遅れた要約では変わらない')
  await send({ id: 'p2', ev: 'summary', text: '全画面でサイドバーが開けない', turn: 3 })
  await wait(100)
  assert.match(await first(), /全画面でサイドバーが開けない/)

  await card.locator('.sub.task.wait').click()
  await wait(200)
  assert.equal(await page.locator('nav .space.on .name').textContent(), 'yagura', '行を押すとその agent へ')
  // The open space's mark runs the whole height of its card, top to bottom.
  const bar = await page.locator('nav .space.on').first().evaluate((el) => {
    const card = el.getBoundingClientRect(), mark = getComputedStyle(el, '::before')
    return { card: Math.round(card.height), mark: Math.round(parseFloat(mark.height)), top: mark.top }
  })
  assert.ok(bar.mark >= bar.card - 1 && bar.top === '0px', `左の線はカードの高さいっぱい（${JSON.stringify(bar)}）`)
  await shot('space-mark', await page.locator('nav .space.on').first().boundingBox())
}
