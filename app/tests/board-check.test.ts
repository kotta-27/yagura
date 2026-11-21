// What the agent that drew a whiteboard is told about how it shows (bridge/src/board-check.ts).
// The measuring itself runs in the page: scripts/scenarios/board-check.mjs.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boardLoaded, boardReport } from '../../bridge/src/board-check.ts'

const none = { measured: true as const, overlaps: [], covered: [], behind: [], squeezed: [], cut: [] }

test('a board that shows well says so in one line', () => {
  assert.equal(boardReport(none), 'Checked the board as shown: nothing overlaps, is squeezed or is cut off.')
})

test('a board not on screen is not passed as fine', () => {
  assert.match(boardReport({ measured: false }), /not checked/)
})

test('each thing found is a line naming the card and how to fix it', () => {
  const r = boardReport({
    measured: true,
    overlaps: [['a', 'b']],
    covered: [
      { label: 'calls', from: 'a', to: 'b', card: 'c' },
      { label: 'reads', from: 'b', to: 'c', under: 'writes' },
    ],
    behind: [{ from: 'a', to: 'd', card: 'b' }],
    squeezed: [{ card: 'levers', text: '承認' }],
    cut: ['wide'],
  })
  const lines = r.split('\n')
  assert.match(lines[0], /show badly/)
  assert.match(r, /Cards "a" and "b" overlap/)
  assert.match(r, /label "calls" \(a → b\) sits on card "c"/)
  assert.match(r, /label "reads" \(b → c\) sits on the label "writes"/)
  assert.match(r, /arrow a → d passes behind card "b"/)
  assert.match(r, /card "levers", "承認" is squeezed/)
  assert.match(r, /Card "wide" holds something wider than itself/)
  assert.match(lines.at(-1)!, /Draw it again with the same name/)
  assert.equal(lines.length, 8, '見出し・6 件・締めの 1 行')
})

test('only a page loaded after the drawing counts', () => {
  assert.match(boardLoaded(1700000000000), /performance\.timeOrigin >= 1700000000000/)
  assert.match(boardLoaded(Number.NaN), /timeOrigin >= 0 /, '数でないものは式に入れない')
})
