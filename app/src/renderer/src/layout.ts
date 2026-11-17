// How a tab's panes are arranged: a tree of splits, each dividing its room between two sides
// (`row`: left and right, `col`: above and below), with a pane at every leaf. Everything here
// works on that tree alone, as fractions of the tab's area (0 to 1), so it can be tested on its own;
// the store holds the trees and PaneLayer draws them.

export type Dir = 'row' | 'col'
export type Layout = { pane: string } | Split
export type Split = { dir: Dir; ratio: number; a: Layout; b: Layout }
export type Side = 'left' | 'right' | 'up' | 'down'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** A split's share of its room never goes below this on either side. */
export const MIN_RATIO = 0.12
export const clampRatio = (r: number) => Math.min(1 - MIN_RATIO, Math.max(MIN_RATIO, r))

const isPane = (l: Layout): l is { pane: string } => 'pane' in l
/** The split along which a side lies: left and right divide a row, up and down a column. */
const axisOf = (side: Side): Dir => (side === 'left' || side === 'right' ? 'row' : 'col')
/** Left and up come first in a split. */
const comesFirst = (side: Side) => side === 'left' || side === 'up'

/** The panes, in order (left to right, top to bottom). */
export const leaves = (l: Layout): string[] => (isPane(l) ? [l.pane] : [...leaves(l.a), ...leaves(l.b)])

/** Where each pane and each divider sits, as fractions of the tab's area. */
export function arrange(l: Layout, r: Rect = { x: 0, y: 0, w: 1, h: 1 }, panes: (Rect & { id: string })[] = [], dividers: (Rect & { node: Split; area: Rect })[] = []) {
  if (isPane(l)) {
    panes.push({ id: l.pane, ...r })
  } else {
    const [ra, rb] =
      l.dir === 'row'
        ? [{ ...r, w: r.w * l.ratio }, { ...r, x: r.x + r.w * l.ratio, w: r.w * (1 - l.ratio) }]
        : [{ ...r, h: r.h * l.ratio }, { ...r, y: r.y + r.h * l.ratio, h: r.h * (1 - l.ratio) }]
    arrange(l.a, ra, panes, dividers)
    arrange(l.b, rb, panes, dividers)
    dividers.push({ node: l, area: r, ...(l.dir === 'row' ? { x: rb.x, y: r.y, w: 0, h: r.h } : { x: r.x, y: rb.y, w: r.w, h: 0 }) })
  }
  return { panes, dividers }
}

/** A layout with `target`'s place split in two, `added` after it. */
export function splitAt(l: Layout, target: string, added: string, dir: Dir): Layout {
  if (isPane(l)) return l.pane === target ? { dir, ratio: 0.5, a: l, b: { pane: added } } : l
  return { ...l, a: splitAt(l.a, target, added, dir), b: splitAt(l.b, target, added, dir) }
}

/** A layout without a pane (its neighbour takes its room); null when it was the only one. */
export function without(l: Layout, target: string): Layout | null {
  if (isPane(l)) return l.pane === target ? null : l
  const a = without(l.a, target)
  const b = without(l.b, target)
  return a && b ? { ...l, a, b } : (a ?? b)
}

/** The pane next to one, on a side: the nearest, and of those the one sharing the longest edge. */
export function neighbor(layout: Layout, id: string, side: Side): string | null {
  const { panes } = arrange(layout)
  const from = panes.find((p) => p.id === id)
  if (!from) return null
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0)
  const eps = 1e-6
  let best: { gap: number; shared: number; id: string } | null = null
  for (const p of panes) {
    if (p.id === from.id) continue
    let gap: number, shared: number
    if (side === 'left' && p.x + p.w <= from.x + eps) [gap, shared] = [from.x - (p.x + p.w), overlap(from.y, from.y + from.h, p.y, p.y + p.h)]
    else if (side === 'right' && p.x >= from.x + from.w - eps) [gap, shared] = [p.x - (from.x + from.w), overlap(from.y, from.y + from.h, p.y, p.y + p.h)]
    else if (side === 'up' && p.y + p.h <= from.y + eps) [gap, shared] = [from.y - (p.y + p.h), overlap(from.x, from.x + from.w, p.x, p.x + p.w)]
    else if (side === 'down' && p.y >= from.y + from.h - eps) [gap, shared] = [p.y - (from.y + from.h), overlap(from.x, from.x + from.w, p.x, p.x + p.w)]
    else continue
    if (shared <= eps) continue
    if (!best || gap < best.gap - eps || (Math.abs(gap - best.gap) < eps && shared > best.shared)) best = { gap, shared, id: p.id }
  }
  return best?.id ?? null
}

/** A layout with one pane put on a side of another (splitting that one's place). */
export function besideOf(l: Layout, target: string, added: string, side: Side): Layout {
  if (isPane(l)) {
    if (l.pane !== target) return l
    const first = comesFirst(side)
    return { dir: axisOf(side), ratio: 0.5, a: first ? { pane: added } : l, b: first ? l : { pane: added } }
  }
  return { ...l, a: besideOf(l.a, target, added, side), b: besideOf(l.b, target, added, side) }
}

/** A layout with two panes' places exchanged. */
export function swapped(l: Layout, x: string, y: string): Layout {
  if (isPane(l)) return l.pane === x ? { pane: y } : l.pane === y ? { pane: x } : l
  return { ...l, a: swapped(l.a, x, y), b: swapped(l.b, x, y) }
}

/**
 * A layout with a pane taken to an edge of the tab, across its whole width (or height), the rest
 * beside it. Null when there is nothing to do: it is the only pane, or it spans that edge already.
 */
export function toEdge(l: Layout, id: string, side: Side): Layout | null {
  const rest = without(l, id)
  if (!rest || isPane(l)) return null
  const first = comesFirst(side)
  const there = first ? l.a : l.b
  if (l.dir === axisOf(side) && isPane(there) && there.pane === id) return null
  return { dir: axisOf(side), ratio: 0.5, a: first ? { pane: id } : rest, b: first ? rest : { pane: id } }
}

/**
 * Moves the divider nearest a pane on the axis of a side a step that way (changing the layout in
 * place). False when no divider runs along that axis beside it.
 */
export function resizeToward(l: Layout, id: string, side: Side, step = 0.05): boolean {
  const axis = axisOf(side)
  const delta = side === 'right' || side === 'down' ? step : -step
  const path: Split[] = []
  const find = (n: Layout): boolean => {
    if (isPane(n)) return n.pane === id
    path.push(n)
    if (find(n.a) || find(n.b)) return true
    path.pop()
    return false
  }
  if (!find(l)) return false
  const node = [...path].reverse().find((n) => n.dir === axis)
  if (!node) return false
  node.ratio = clampRatio(node.ratio + delta)
  return true
}

/** Every split shares its room by how many panes each side holds (in place). Returns the panes counted. */
export function equalize(l: Layout): number {
  if (isPane(l)) return 1
  const a = equalize(l.a)
  const b = equalize(l.b)
  l.ratio = a / (a + b)
  return a + b
}

/** Where a pane dragged onto another lands: a side of it (near an edge), or its place (the middle third). */
export interface Drop {
  target: string
  side: Side | 'swap'
}

/** Where a pane would land, dropped at a point given as fractions of the tab; null over itself or nothing. */
export function dropAt(l: Layout, id: string, fx: number, fy: number): Drop | null {
  const r = arrange(l).panes.find((p) => fx >= p.x && fx <= p.x + p.w && fy >= p.y && fy <= p.y + p.h)
  if (!r || r.id === id) return null
  // Distance to each edge, as a share of the pane's size.
  const u = (fx - r.x) / r.w
  const v = (fy - r.y) / r.h
  const edges: [Side, number][] = [
    ['left', u],
    ['right', 1 - u],
    ['up', v],
    ['down', 1 - v],
  ]
  const [side, d] = edges.reduce((m, e) => (e[1] < m[1] ? e : m))
  return { target: r.id, side: d < 0.3 ? side : 'swap' }
}

/** The part of the tab a drop would take, to show before it happens. */
export function landingOf(l: Layout, drop: Drop): Rect | null {
  const r = arrange(l).panes.find((p) => p.id === drop.target)
  if (!r) return null
  const half = { left: { w: r.w / 2 }, right: { x: r.x + r.w / 2, w: r.w / 2 }, up: { h: r.h / 2 }, down: { y: r.y + r.h / 2, h: r.h / 2 }, swap: {} }
  return { x: r.x, y: r.y, w: r.w, h: r.h, ...half[drop.side] }
}
