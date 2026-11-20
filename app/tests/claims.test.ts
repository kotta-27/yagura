// Holding an agent back before it edits a file another agent has just edited (bridge/src/claims.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CLAIM_WINDOW, Claims, clashReason } from '../../bridge/src/claims.ts'

const T = 1_800_000_000_000
const FILE = '/w/bridge/src/board.ts'

test('an agent editing its own files is never held back', () => {
  const c = new Claims()
  assert.equal(c.check('a', FILE, T), null, '誰も触っていない')
  c.note('a', FILE, T)
  assert.equal(c.check('a', FILE, T + 1000), null, '自分の編集')
  assert.equal(c.check('b', '/w/other.ts', T + 1000), null, '別のファイル')
})

test('a file another agent edited lately holds the agent back once, then lets it through', () => {
  const c = new Claims()
  c.note('a', FILE, T)
  assert.deepEqual(c.check('b', FILE, T + 60_000), { by: 'a', at: T })
  assert.equal(c.check('b', FILE, T + 61_000), null, '一度伝えたら通す')
  c.note('b', FILE, T + 61_000)
  assert.deepEqual(c.check('a', FILE, T + 90_000), { by: 'b', at: T + 61_000 }, '今度は a が止まる番')
  assert.equal(c.check('a', FILE, T + 91_000), null)
})

test('an old edit is not work in progress', () => {
  const c = new Claims()
  c.note('a', FILE, T)
  assert.equal(c.check('b', FILE, T + CLAIM_WINDOW + 1), null)
  assert.deepEqual(c.check('b', FILE, T + CLAIM_WINDOW), { by: 'a', at: T }, 'ちょうど 10 分はまだ数える')
})

test('of several others, the one that edited most lately is named; a third agent is told of anew', () => {
  const c = new Claims()
  c.note('a', FILE, T)
  c.note('c', FILE, T + 5000)
  assert.deepEqual(c.check('b', FILE, T + 6000), { by: 'c', at: T + 5000 })
  assert.equal(c.check('b', FILE, T + 7000), null)
  c.note('a', FILE, T + 8000)
  assert.deepEqual(c.check('b', FILE, T + 9000), { by: 'a', at: T + 8000 }, '別の相手が後から触ったら、また伝える')
})

test('an agent started again is told again', () => {
  const c = new Claims()
  c.note('a', FILE, T)
  assert.ok(c.check('b', FILE, T + 1000))
  c.forget('b')
  assert.ok(c.check('b', FILE, T + 2000))
})

test('what the agent is told: who, how long ago, and what to do', () => {
  const r = clashReason(FILE, 'pane p3, asked "Add pie charts"', 3 * 60_000)
  assert.match(r, /pane p3, asked "Add pie charts"\) edited \/w\/bridge\/src\/board\.ts 3 minutes ago/)
  assert.match(r, /Read the file again/)
  assert.match(r, /SendMessage/)
  assert.match(clashReason(FILE, 'x', 5000), /1 minute ago/)
})
