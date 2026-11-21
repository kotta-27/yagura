// The reminder an agent gets after working a while without a word to the user (bridge/src/quiet.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Quiet, reminder } from '../../bridge/src/quiet.ts'

const s = (n: number) => n * 1000

test('quiet long enough, over enough tool calls: the next tool result carries a reminder', () => {
  const q = new Quiet(0, 40, 3)
  assert.equal(q.tool(s(10)), null)
  assert.equal(q.tool(s(20)), null)
  assert.equal(q.tool(s(30)), null, 'three calls, but not yet 40 seconds')
  assert.equal(q.tool(s(45)), reminder(45, 4))
})

test('one slow command is not a silence to break', () => {
  const q = new Quiet(0, 40, 3)
  assert.equal(q.tool(s(120)), null)
  assert.equal(q.tool(s(130)), null)
  assert.match(q.tool(s(140))!, /no message from you for 140s while you worked \(3 tool calls\)/)
})

test('it asks once a stretch: after a reminder, or a word to the user, the clock starts again', () => {
  const q = new Quiet(0, 40, 3)
  for (const t of [10, 20, 30]) q.tool(s(t))
  assert.ok(q.tool(s(50)))
  assert.equal(q.tool(s(60)), null, 'not straight after a reminder')
  q.said(s(70))
  for (const t of [80, 90, 100]) assert.equal(q.tool(s(t)), null, 'it spoke: quiet only since then')
  assert.ok(q.tool(s(115)))
})

test('0 seconds turns it off', () => {
  const q = new Quiet(0, 0, 3)
  for (let i = 1; i <= 10; i++) assert.equal(q.tool(s(i * 60)), null)
})

test('the reminder says it is from yagura, how long, and what to write', () => {
  const r = reminder(52, 4)
  assert.match(r, /^\(From yagura, not the user\.\)/)
  assert.match(r, /52s/)
  assert.match(r, /what you have found or done so far and what you will do next/)
})
