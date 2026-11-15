// What a long piece of work shows: the to-do list kept in sight, how the turn ended and what
// it changed, a usage limit coming close, what "always allow" would allow, and a plan's choices.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

const todos = (states) => ({
  ev: 'tool_use', toolUseId: `t${states.join('')}`, name: 'TodoWrite', sub: null,
  input: { todos: ['Find the session calls', 'Move them to the new API', 'Run the tests'].map((content, i) => ({ content, activeForm: content.replace(/^(\w+)/, '$1ing').replace('Runing', 'Running').replace('Moveing', 'Moving'), status: states[i] })) },
})

export default async ({ page, assert, send, wait, shot, main }) => {
  await main(({ ipcMain }) => {
    globalThis.asked = []
    ipcMain.removeHandler('agent')
    ipcMain.handle('agent', (_e, cmd) => void globalThis.asked.push(cmd))
  })
  const pane = page.locator('.agent:visible')
  await send({ ev: 'user', text: 'Move the session calls to the new API', notes: [], reviews: [], images: [] })
  await send(todos(['completed', 'in_progress', 'pending']))
  await send({ ev: 'tool_use', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/a.ts', old_string: 'old()', new_string: 'next()\nmore()' }, sub: null })
  await send({ ev: 'tool_result', toolUseId: 'e1', text: 'ok', images: [], isError: false, sub: null })
  await send({ ev: 'tool_use', toolUseId: 'b1', name: 'Bash', input: { command: 'npm test' }, sub: null })
  await send({ ev: 'tool_result', toolUseId: 'b1', text: 'running\n' + 'log line\n'.repeat(30) + 'Tests: 41 passed, 1 failed', images: [], isError: false, sub: null })
  await send({ ev: 'rate_limit', status: 'allowed_warning', kind: 'five_hour', utilization: 0.92, resetsAt: Math.floor(Date.now() / 1000) + 3600 })
  await wait(300)
  assert.match(await pane.locator('.todos').innerText(), /1\/3[\s\S]*Moving them/, 'to-do が入力欄の上に')
  assert.match(await pane.locator('.limit').innerText(), /Close to the 5-hour limit · resets/)
  assert.match(await pane.locator('.tool .gist').last().innerText(), /Tests: 41 passed, 1 failed/, 'コマンドの出力は結果の行')

  // A request with something to remember, then a plan.
  await send({ ev: 'permission', reqId: 'r1', tool: 'Bash', input: { command: 'npm install zod' }, reason: null, toolUseId: null, fromSub: false, always: 'Bash(npm install:*) in this project (just you)' })
  await wait(300)
  assert.match(await pane.locator('.approval footer').innerText(), /Always allow\s+Bash\(npm install:\*\) in this project/)
  await shot('working')
  await send({ ev: 'permission_answered', reqId: 'r1', allow: true })
  await send({ ev: 'permission', reqId: 'r2', tool: 'ExitPlanMode', input: { plan: '1. Move\n2. Test' }, reason: null, toolUseId: null, fromSub: false, always: 'accepting edits for this session' })
  await wait(300)
  assert.match(await pane.locator('.approval footer').innerText(), /Approve[\s\S]*Approve and accept edits[\s\S]*Keep planning/)
  await shot('plan')
  await pane.locator('.approval footer button', { hasText: 'Keep planning' }).first().click()
  const last = await main(() => globalThis.asked.filter((c) => c.cmd === 'permission').at(-1))
  assert.deepEqual([last.reqId, last.allow, last.message], ['r2', false, 'Keep planning.'])
  await send({ ev: 'permission_answered', reqId: 'r2', allow: false })

  // The end: what changed, with a way to review it.
  await send(todos(['completed', 'completed', 'completed']))
  await send({ ev: 'result', ok: true, cost: 0, turns: 7, durationMs: 194000 })
  await wait(300)
  const done = await pane.locator('.done').last().innerText()
  assert.match(done, /Done[\s\S]*7 turns[\s\S]*3m 14s[\s\S]*1 file changed \+2 −1 · Review/)
  assert.equal(await pane.locator('.todos').count(), 0, '全部済んで止まれば消える')
  await shot('done')
  await pane.locator('.done .changed').last().click()
  await wait(500)
  assert.equal(await page.locator('.pane:visible').count(), 2, 'Review で Changes が開く')
  assert.match(await page.locator('.scope.on').innerText(), /Agent edits/)

  // A guess at the next message sits in the empty input; → takes it.
  await page.locator('.pane').first().click({ position: { x: 300, y: 200 } })
  await send({ ev: 'suggestion', text: 'run the tests again' })
  await wait(200)
  const box = page.locator('.agent:visible textarea').first()
  assert.match(await box.getAttribute('placeholder'), /^run the tests again/)
  await shot('suggestion')
  await box.press('ArrowRight')
  assert.equal(await box.inputValue(), 'run the tests again', '→ で入力に入る')
  await box.fill('')
  assert.doesNotMatch(await box.getAttribute('placeholder'), /run the tests/, '使ったら消える')

  // Interrupted: neutral, not a failure.
  await send({ ev: 'user', text: 'Again', notes: [], reviews: [], images: [] })
  await page.locator('.pane').first().click({ position: { x: 300, y: 200 } })
  await page.locator('.agent:visible textarea').first().press('Escape')
  await send({ ev: 'result', ok: false, cost: 0, turns: 1, durationMs: 4000 })
  await wait(200)
  assert.match(await pane.locator('.done').last().innerText(), /Interrupted[\s\S]*1 turn\b/)
}
