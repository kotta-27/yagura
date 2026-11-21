// The Council pane's state as the bridge reports a council, and the members' shapes (src/renderer/src/council.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyCouncil, blobPath, councilRunning, newCouncil, standing, stopCouncil, verdictText } from '../src/renderer/src/council.ts'

const MEMBERS = [{ id: 'cautious', name: 'Cautious', shape: 'round' }, { id: 'bold', name: 'Bold', shape: 'spiky' }, { id: 'user', name: "User's side", shape: 'wavy' }]
const op = (vote: string) => ({ vote, claim: `${vote}!`, reasons: [{ point: 'p', evidence: 'f.ts:1' }], condition: '' })

function started() {
  const c = newCouncil()
  applyCouncil(c, { at: 'start', question: 'Ship it?', members: MEMBERS }, 1000)
  return c
}

test('a council from the question to the verdict', () => {
  const c = started()
  assert.equal(c.phase, 'opening')
  assert.equal(councilRunning(c), true)
  assert.deepEqual(c.members.map((m) => m.state), ['waiting', 'waiting', 'waiting'])

  applyCouncil(c, { at: 'opening', member: 'bold', state: 'thinking' })
  applyCouncil(c, { at: 'reading', member: 'bold', tool: 'Read', what: '/w/app/x.ts' })
  assert.deepEqual([c.members[1].reading, c.members[1].searching], ['/w/app/x.ts', false])
  applyCouncil(c, { at: 'reading', member: 'bold', tool: 'Grep', what: 'useAuth' })
  assert.deepEqual([c.members[1].reading, c.members[1].searching], ['useAuth', true], '検索は検索と分かる')
  applyCouncil(c, { at: 'reading', member: 'user', tool: 'Grep', what: 'x' })
  assert.equal(c.members[2].reading, '', 'まだ考え始めていないメンバーには付かない')
  applyCouncil(c, { at: 'opening', member: 'bold', state: 'said', opinion: op('for') })
  assert.equal(c.members[1].reading, '')
  assert.equal(standing(c.members[1])!.vote, 'for')

  applyCouncil(c, { at: 'rebuttal', member: 'bold', state: 'thinking' })
  assert.equal(c.phase, 'rebuttal')
  applyCouncil(c, { at: 'rebuttal', member: 'bold', state: 'said', opinion: { ...op('against'), changed: true, rebuttals: [] } })
  assert.equal(c.members[1].first!.vote, 'for', '最初の答えは残る')
  assert.equal(standing(c.members[1])!.vote, 'against')

  applyCouncil(c, { at: 'verdict', verdict: { outcome: 'against', tally: { for: 0, against: 2, conditional: 0 }, ungrounded: ['user'], conditions: [] } }, 9000)
  assert.equal(c.phase, 'done')
  assert.equal(c.endedAt, 9000)
  assert.equal(councilRunning(c), false)
})

test('a member that fails says why; one stopped mid-way keeps what was said', () => {
  const c = started()
  applyCouncil(c, { at: 'opening', member: 'cautious', state: 'said', opinion: op('against') })
  applyCouncil(c, { at: 'opening', member: 'bold', state: 'failed', message: 'rate limited' })
  applyCouncil(c, { at: 'opening', member: 'user', state: 'thinking' })
  assert.equal(c.members[1].message, 'rate limited')
  applyCouncil(c, { at: 'stopped' }, 5000)
  assert.equal(c.phase, 'stopped')
  assert.deepEqual(c.members.map((m) => m.state), ['said', 'failed', 'waiting'])
  applyCouncil(c, { at: 'opening', member: 'user', state: 'said', opinion: op('for') })
  assert.equal(c.members[2].first, null, '止めた後に届いた答えは入れない')
})

test('a new question starts over; an error ends it with its message', () => {
  const c = started()
  applyCouncil(c, { at: 'opening', member: 'bold', state: 'said', opinion: op('for') })
  applyCouncil(c, { at: 'start', question: 'Another?', members: MEMBERS })
  assert.equal(c.question, 'Another?')
  assert.equal(c.members[1].first, null)
  applyCouncil(c, { at: 'error', message: 'no bridge' })
  assert.equal(c.phase, 'error')
  assert.equal(c.message, 'no bridge')
  const d = started()
  stopCouncil(d)
  assert.equal(d.phase, 'stopped')
})

test('the verdict in a line', () => {
  const v = (outcome: 'for' | 'against' | 'split', f: number, a: number, c = 0) => ({ outcome, tally: { for: f, against: a, conditional: c }, ungrounded: [], conditions: [] })
  assert.equal(verdictText(v('for', 2, 1)), 'In favour, 2 to 1')
  assert.equal(verdictText(v('for', 1, 1, 1)), 'In favour, 2 to 1', '条件つきは賛成に数える')
  assert.equal(verdictText(v('against', 1, 2)), 'Against, 2 to 1')
  assert.equal(verdictText(v('split', 1, 1)), 'Split, 1 to 1')
  assert.equal(verdictText(v('split', 0, 0)), 'No vote counted')
})

test('shapes: the same seed gives the same outline; poses of a shape can be animated into each other', () => {
  const commands = (d: string) => d.replace(/[-\d. ]/g, '')
  for (const shape of ['round', 'spiky', 'wavy'] as const) {
    assert.equal(blobPath(shape, 'a', 0), blobPath(shape, 'a', 0))
    assert.notEqual(blobPath(shape, 'a', 0), blobPath(shape, 'a', 1), '別のポーズは別の輪郭')
    assert.notEqual(blobPath(shape, 'a', 0), blobPath(shape, 'b', 0), '別のメンバーは別の輪郭')
    assert.equal(commands(blobPath(shape, 'a', 0)), commands(blobPath(shape, 'a', 1)), '命令の並びは同じ')
    assert.ok(!/NaN/.test(blobPath(shape, 'a', 0)))
  }
  assert.match(blobPath('round', 'a', 0), /^M[-\d. ]+(C[-\d. ]+){8}Z$/, '丸は曲線 8 本')
  assert.match(blobPath('spiky', 'a', 0), /^M[-\d. ]+(L[-\d. ]+){17}Z$/, 'とがりは直線だけ')
  // Within the size asked for, with room for the widest reach.
  const far = (d: string) => Math.max(...d.match(/-?\d+(\.\d+)?/g)!.map((n) => Math.abs(Number(n))))
  for (const shape of ['round', 'spiky', 'wavy'] as const) assert.ok(far(blobPath(shape, 'x', 2, 100)) <= 130, shape)
})
