// The Team pane's floor: rooms, desks and who stands where (src/renderer/src/team.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent, newAgent } from '../src/renderer/src/agent.ts'
import { CLASH_WINDOW, LOBBY, OUTSIDE, roomOf, teamOf } from '../src/renderer/src/team.ts'

const CWD = '/w'
const NOW = 1_800_000_000_000

/** An agent that has been asked something, with a way to feed it events. */
function agent(id: string, request = 'Fix the board') {
  const a = newAgent(id, CWD, '', 'default')
  const ev = (e: object) => applyEvent(a, { id, ...e })
  ev({ ev: 'user', text: request })
  let n = 0
  /** A tool call that has finished (or is still running), on a file. */
  const tool = (name: string, path: string, o: { running?: boolean; failed?: boolean; at?: number } = {}) => {
    const toolUseId = `${id}-${++n}`
    ev({ ev: 'tool_use', toolUseId, name, input: { file_path: path }, sub: null })
    const t = a.entries.findLast((e) => e.kind === 'tool')!
    if (t.kind !== 'tool') throw new Error('no tool')
    t.startedAt = o.at ?? NOW
    if (!o.running) {
      ev({ ev: 'tool_result', toolUseId, content: '', isError: !!o.failed })
      t.endedAt = o.at ?? NOW
    }
  }
  return { a, ev, tool }
}

test('a file is in the room of its folder, two levels deep at most', () => {
  assert.equal(roomOf('/w/app/src/main/index.ts', CWD), 'app/src')
  assert.equal(roomOf('/w/bridge/package.json', CWD), 'bridge')
  assert.equal(roomOf('/w/README.md', CWD), '/')
  assert.equal(roomOf('docs/a.md', CWD), 'docs', '相対パスはスペースのフォルダから')
  assert.equal(roomOf('/elsewhere/x.ts', CWD), OUTSIDE)
  assert.equal(roomOf('/w2/x.ts', CWD), OUTSIDE, '名前が似ているだけの別のフォルダ')
})

test('an agent that touched nothing stands in the lobby, resting', () => {
  const { a } = agent('p1')
  a.phase = 'idle'
  const t = teamOf([a], CWD, '/home', NOW)
  assert.deepEqual(t.rooms.map((r) => r.name), [LOBBY])
  assert.equal(t.members[0].room, LOBBY)
  assert.equal(t.members[0].mood, 'idle')
  assert.equal(t.members[0].doing, '')
  assert.equal(t.members[0].name, 'Fix the board')
})

test('an agent stands where it last read or edited; its edits are desks', () => {
  const { a, tool } = agent('p1')
  tool('Edit', '/w/bridge/src/board.ts')
  tool('Read', '/w/app/src/main/index.ts')
  a.phase = 'running'
  const t = teamOf([a], CWD, '/home', NOW)
  const m = t.members[0]
  assert.equal(m.room, 'app/src', '最後に読んだファイルの部屋')
  assert.equal(m.file, 'app/src/main/index.ts')
  assert.deepEqual(m.edited, ['bridge/src/board.ts'])
  assert.equal(m.mood, 'working')
  assert.deepEqual(t.rooms.map((r) => [r.name, r.desks.map((d) => d.name), r.members.length]), [
    ['app/src', [], 1],
    ['bridge/src', ['board.ts'], 0],
  ])
  assert.deepEqual(t.rooms[1].desks[0].owners, ['p1'])
})

test('moods: waiting for approval, writing, done unseen, error', () => {
  const { a } = agent('p1')
  const mood = () => teamOf([a], CWD, '', NOW).members[0].mood
  a.phase = 'waiting'
  assert.equal(mood(), 'waiting')
  assert.match(teamOf([a], CWD, '', NOW).members[0].doing, /Needs approval/)
  a.phase = 'responding'
  assert.equal(mood(), 'writing')
  a.phase = 'idle'
  a.unread = true
  assert.equal(mood(), 'done')
  a.phase = 'error'
  assert.equal(mood(), 'error')
})

test('a file two agents edited lately is a clash; an old edit is not', () => {
  const one = agent('p1')
  const two = agent('p2', 'Add charts')
  one.tool('Edit', '/w/bridge/src/board.ts', { at: NOW - 5 * 60_000 })
  two.tool('Write', '/w/bridge/src/board.ts', { at: NOW - 60_000 })
  two.tool('Edit', '/w/bridge/src/main.ts', { at: NOW - 60_000 })
  let t = teamOf([one.a, two.a], CWD, '', NOW)
  assert.deepEqual(t.clashes.map((d) => [d.path, d.owners]), [['bridge/src/board.ts', ['p1', 'p2']]])
  assert.deepEqual(t.rooms.find((r) => r.name === 'bridge/src')!.desks.map((d) => [d.name, d.clash]), [['board.ts', true], ['main.ts', false]], 'ぶつかっている机が先')
  assert.deepEqual(t.members.map((m) => m.hue), [0, 1])

  t = teamOf([one.a, two.a], CWD, '', NOW + CLASH_WINDOW)
  assert.deepEqual(t.clashes, [], '30 分より前の編集は数えない')
  assert.deepEqual(t.rooms.find((r) => r.name === 'bridge/src')!.desks[0].owners, ['p1', 'p2'], '持ち主としては残る')
})

test('an edit under way marks its desk active; a failed edit leaves none', () => {
  const one = agent('p1')
  one.tool('Edit', '/w/app/a.ts', { running: true })
  one.tool('Edit', '/w/app/b.ts', { failed: true })
  const t = teamOf([one.a], CWD, '', NOW)
  assert.deepEqual(t.rooms.find((r) => r.name === 'app')!.desks.map((d) => [d.name, d.active]), [['a.ts', ['p1']]])
  assert.equal(t.members[0].file, 'app/b.ts', '失敗しても、そこにいたことは確か')
})

test('an edit still running clashes with a recent one, however long it has run', () => {
  const one = agent('p1')
  const two = agent('p2')
  one.tool('Edit', '/w/a.ts', { running: true, at: NOW - 2 * CLASH_WINDOW })
  two.tool('Edit', '/w/a.ts', { at: NOW - 1000 })
  assert.equal(teamOf([one.a, two.a], CWD, '', NOW).clashes.length, 1)
})

test("a subagent's edits count as its agent's", () => {
  const { a, ev } = agent('p1')
  ev({ ev: 'tool_use', toolUseId: 'S', name: 'Agent', input: { description: 'Do it' }, sub: null })
  ev({ ev: 'tool_use', toolUseId: 'E', name: 'Edit', input: { file_path: '/w/tui/src/app.rs' }, sub: 'S' })
  const t = teamOf([a], CWD, '', NOW)
  assert.equal(t.members[0].room, 'tui/src')
  assert.deepEqual(t.rooms[0].desks[0].owners, ['p1'])
})
