// The Team pane: the agents of a space as figures on a floor. Each stands in the room (folder) of the
// file it touched last, the files they edited are desks, and a file two agents edited is marked as a
// clash. A figure moves to another room when its agent does; clicking one goes to its pane.
// The events are made up; nothing is sent to Claude.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'team'], ['agent'], ['agent'], ['agent']] }], { folded: true }, cwd)

/** Sends a few agents' work (also used by `npm run sandbox -- team`). */
export async function setup({ send, ws: w, cwd }) {
  const [board, charts, docs, fresh] = Object.values(w.panes).filter((p) => p.type === 'agent').map((p) => p.id)
  const now = Date.now()
  let n = 0
  const call = async (id, name, file, { ago = 60, running = false } = {}) => {
    const toolUseId = `t${++n}`
    await send({ id, ev: 'tool_use', toolUseId, name, input: { file_path: `${cwd}/${file}` }, sub: null, at: now - ago * 1000 })
    if (!running) await send({ id, ev: 'tool_result', toolUseId, text: '', images: [], isError: false, sub: null, at: now - ago * 1000 + 500 })
  }
  const ask = async (id, text, name) => {
    await send({ id, ev: 'user', text, notes: [], reviews: [], images: [] })
    await send({ id, ev: 'status', state: 'running' })
    await send({ id, ev: 'summary', text: name })
  }
  await ask(board, 'ボードの矢印が重なるのを直して', 'Fix board arrows')
  await call(board, 'Read', 'bridge/src/main.ts', { ago: 300 })
  await call(board, 'Edit', 'bridge/src/board.ts', { ago: 200 })
  await call(board, 'Edit', 'bridge/src/board.ts', { running: true, ago: 3 })

  await ask(charts, 'ボードに円グラフを足して', 'Add pie charts')
  await call(charts, 'Edit', 'bridge/src/board.ts', { ago: 120 })
  await call(charts, 'Edit', 'bridge/src/board-parts.ts', { ago: 90 })
  await call(charts, 'Write', 'app/tests/board.test.ts', { ago: 30 })
  await send({ id: charts, ev: 'tool_use', toolUseId: 'run', name: 'Bash', input: { command: 'npm test' }, sub: null, at: now - 5000 })
  await send({ id: charts, ev: 'permission', reqId: 'r1', tool: 'Bash', input: { command: 'npm test' }, reason: null, toolUseId: 'run', fromSub: false })

  await ask(docs, 'README を更新して', 'Update the README')
  await call(docs, 'Edit', 'README.md', { ago: 400 })
  await send({ id: docs, ev: 'text', text: '更新しました。', sub: null })
  await send({ id: docs, ev: 'result', ok: true, cost: 0.1, turns: 3, durationMs: 40_000 })
  return { board, charts, docs, fresh, call }
}

export default async (t) => {
  const { page, assert, shot, wait, eventually } = t
  const { board, charts, docs, fresh, call } = await setup(t)
  await wait(1300)

  const team = page.locator('.team:visible')
  // Each room (a plot with a house) and the figures standing on it.
  const rooms = () =>
    team.evaluate((el) => [...el.querySelectorAll('.room')].map((r) => [r.dataset.room, [...el.querySelectorAll('.figure')].filter((f) => f.dataset.room === r.dataset.room).map((f) => f.dataset.name)]))
  // (Rooms stand in the order they appeared; here they are compared by name.)
  const byName = (list) => [...list].sort((x, y) => x[0].localeCompare(y[0]))
  assert.deepEqual(byName(await rooms()), byName([
    ['Lobby', ['（シナリオの会話）']],
    ['demo', ['Update the README']],
    ['app/tests', ['Add pie charts']],
    ['bridge/src', ['Fix board arrows']],
  ]), '部屋（フォルダ）と、そこにいるエージェント')

  // Bricks, from the ground up: the clash on top, with both owners; the one being edited glows.
  const desk = team.locator('.room[data-room="bridge/src"] .desk')
  assert.deepEqual(await desk.evaluateAll((els) => els.map((el) => [el.querySelector('.file').textContent, el.classList.contains('clash'), el.classList.contains('active'), el.querySelectorAll('.owners i').length])), [
    ['board-parts.ts', false, false, 1],
    ['board.ts', true, true, 2],
  ])
  assert.match(await team.locator('.alert').innerText(), /1 file edited by more than one agent\s+bridge\/src\/board\.ts/)

  // How each is doing, over its head and in the roster.
  const moods = () => team.locator('.figure').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.dataset.name, [...el.classList].find((c) => ['working', 'writing', 'waiting', 'done', 'idle', 'error'].includes(c))])))
  assert.deepEqual(await moods(), { '（シナリオの会話）': 'idle', 'Update the README': 'done', 'Add pie charts': 'waiting', 'Fix board arrows': 'working' })
  assert.match(await team.locator('.tag.waiting .bubble').innerText(), /Needs approval: Bash npm test/)
  assert.equal(await team.locator('.figure.waiting .mark').innerText(), '!')
  assert.match(await team.locator('.card.working').innerText(), /Fix board arrows\s+Working · \d+s/)
  assert.match(await team.locator('.card.waiting .files').innerText(), /app\/tests\/board\.test\.ts, bridge\/src\/board-parts\.ts, bridge\/src\/board\.ts/)
  // The name of each figure is drawn right under its feet (over the heads it hid the houses' names).
  // (It walks there with its figure, for a second: looked at until it has arrived.)
  await eventually(async () => {
    const under = await team.evaluate((el) => [...el.querySelectorAll('.figure')].map((f) => {
      const body = f.querySelector('.sprite').getBoundingClientRect(), tag = el.querySelector(`.tag[data-name="${f.dataset.name}"]`).getBoundingClientRect()
      return { dx: Math.round(Math.abs((body.left + body.right) / 2 - (tag.left + tag.right) / 2)), gap: Math.round(tag.top - body.bottom) }
    }))
    for (const o of under) assert.ok(o.dx <= 3 && o.gap >= -4 && o.gap <= 14, `名札は足元のすぐ下: ${JSON.stringify(under)}`)
  })
  // No name tag or bubble lies on a house's name: what is drawn at the middle of each name is the name itself
  // (a name is drawn slanted, so its bounding box says little).
  const hidden = await team.evaluate((el) =>
    [...el.querySelectorAll('.room h3')].filter((h) => {
      const r = h.getBoundingClientRect()
      return !!document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest('.tag')
    }).map((h) => h.textContent),
  )
  assert.deepEqual(hidden, [], '家の名前に名札がかぶらない')
  await shot('floor')

  // An agent that moves on to another folder walks to that room.
  const before = await team.evaluate((el) => Object.fromEntries([...el.querySelectorAll('.room')].map((r) => [r.dataset.room, `${r.style.left} ${r.style.top} ${r.style.getPropertyValue('--roof')}`])))
  await call(board, 'Read', 'app/src/main/browser.ts', { ago: 0 })
  await eventually(async () => assert.deepEqual((await rooms()).find((r) => r[0] === 'app/src'), ['app/src', ['Fix board arrows']]))
  // The rooms that were there keep their plots and their roofs' colours.
  const placed = () => team.evaluate((el) => Object.fromEntries([...el.querySelectorAll('.room')].map((r) => [r.dataset.room, `${r.style.left} ${r.style.top} ${r.style.getPropertyValue('--roof')}`])))
  const after = await placed()
  for (const [name, at] of Object.entries(before)) assert.equal(after[name], at, `${name} は動かず、色も変わらない`)
  // Past the walk (1.1s), so the picture is of figures standing.
  await wait(1300)
  await shot('moved')

  // Clicking a figure goes to its agent's pane.
  await team.locator('.figure[data-name="Update the README"] .sprite').click()
  await eventually(async () => assert.equal((await t.saved()).spaces[0].tabs[(await t.saved()).spaces[0].active].focus, docs))
  assert.ok(fresh)
  assert.ok(charts)
}
