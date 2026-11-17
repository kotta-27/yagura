// How a tab's panes are arranged: splitting, closing, moving, resizing, and where a dragged pane lands.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange, besideOf, clampRatio, dropAt, equalize, landingOf, leaves, neighbor, resizeToward, splitAt, swapped, toEdge, without } from '../src/renderer/src/layout.ts'
import type { Layout } from '../src/renderer/src/layout.ts'

const p = (pane: string): Layout => ({ pane })
/** a | b, side by side. */
const row = (a: Layout, b: Layout, ratio = 0.5): Layout => ({ dir: 'row', ratio, a, b })
/** a over b. */
const col = (a: Layout, b: Layout, ratio = 0.5): Layout => ({ dir: 'col', ratio, a, b })

// A | (B over C)
const three = () => row(p('A'), col(p('B'), p('C')))

test('panes in order, and where each sits', () => {
  assert.deepEqual(leaves(three()), ['A', 'B', 'C'])
  const { panes, dividers } = arrange(three())
  assert.deepEqual(panes, [
    { id: 'A', x: 0, y: 0, w: 0.5, h: 1 },
    { id: 'B', x: 0.5, y: 0, w: 0.5, h: 0.5 },
    { id: 'C', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
  ])
  assert.equal(dividers.length, 2)
})

test('splitting a pane puts the new one after it; closing one gives its room to its neighbour', () => {
  assert.deepEqual(leaves(splitAt(three(), 'B', 'D', 'row')), ['A', 'B', 'D', 'C'])
  assert.deepEqual(without(three(), 'B'), row(p('A'), p('C')))
  assert.equal(without(p('A'), 'A'), null, '最後の 1 枚は消せない')
})

test('the neighbour on a side: the nearest, and of those the one sharing the longest edge', () => {
  assert.equal(neighbor(three(), 'A', 'right'), 'B', '同じ近さなら上から')
  assert.equal(neighbor(three(), 'C', 'left'), 'A')
  assert.equal(neighbor(three(), 'B', 'down'), 'C')
  assert.equal(neighbor(three(), 'A', 'left'), null)
  // A over B, with C to the right of B only: from C leftward the one sharing an edge is B.
  const l = row(col(p('A'), p('B')), col(p('X'), p('C'), 0.6))
  assert.equal(neighbor(l, 'C', 'left'), 'B')
})

test('moving a pane beside another, or swapping their places', () => {
  assert.deepEqual(leaves(besideOf(without(three(), 'A')!, 'C', 'A', 'left')), ['B', 'A', 'C'])
  assert.deepEqual(besideOf(p('B'), 'B', 'A', 'up'), col(p('A'), p('B')))
  assert.deepEqual(leaves(swapped(three(), 'A', 'C')), ['C', 'B', 'A'])
})

test('to an edge of the tab: across its whole height, unless it spans that edge already', () => {
  assert.deepEqual(toEdge(three(), 'C', 'left'), row(p('C'), row(p('A'), p('B'))))
  assert.deepEqual(toEdge(three(), 'B', 'down'), col(row(p('A'), p('C')), p('B')))
  assert.equal(toEdge(three(), 'A', 'left'), null, 'もう左端の全高にいる')
  assert.equal(toEdge(p('A'), 'A', 'right'), null, '1 枚だけ')
})

test('resizing moves the nearest divider on that axis, within bounds', () => {
  const l = three()
  assert.equal(resizeToward(l, 'B', 'down'), true)
  assert.equal((l as any).b.ratio, 0.55, 'B の下の境目が動く')
  assert.equal(resizeToward(l, 'B', 'left'), true)
  assert.equal((l as any).ratio, 0.45, '左右は外側の境目')
  for (let i = 0; i < 20; i++) resizeToward(l, 'A', 'left')
  assert.equal((l as any).ratio, 0.12, 'それ以上は狭まらない')
  assert.equal(resizeToward(row(p('A'), p('B')), 'A', 'up'), false, 'その向きの境目がない')
  assert.equal(clampRatio(0.99), 0.88)
})

test('evening out shares room by how many panes each side holds', () => {
  const l = row(p('A'), col(p('B'), p('C'), 0.8), 0.2)
  assert.equal(equalize(l), 3)
  assert.equal((l as any).ratio, 1 / 3)
  assert.equal((l as any).b.ratio, 0.5)
})

test('a dragged pane lands on the side of another nearest the pointer, or in its place from the middle', () => {
  const l = three()
  assert.deepEqual(dropAt(l, 'A', 0.52, 0.25), { target: 'B', side: 'left' })
  assert.deepEqual(dropAt(l, 'A', 0.75, 0.48), { target: 'B', side: 'down' })
  assert.deepEqual(dropAt(l, 'A', 0.75, 0.25), { target: 'B', side: 'swap' })
  assert.equal(dropAt(l, 'A', 0.25, 0.5), null, '自分の上')
  assert.deepEqual(landingOf(l, { target: 'B', side: 'left' }), { x: 0.5, y: 0, w: 0.25, h: 0.5 })
  assert.deepEqual(landingOf(l, { target: 'C', side: 'swap' }), { x: 0.5, y: 0.5, w: 0.5, h: 0.5 })
})
