// What the agent that drew a whiteboard is told about how it shows: cards on cards, labels that
// cannot be read, arrows behind cards, text squeezed into a column too narrow for it, content cut
// off at a card's edge. The app measures the board in the preview right after it is drawn (the
// whiteboard tool asks it to, app/src/main/browser.ts) with BOARD_CHECK, and the tool's answer
// carries boardReport of what was found, so the agent can draw it again before the user sees it.

/** A link as the board draws it: between two cards it has, not from a card to itself. */
type Ends = { from: string; to: string }

export type BoardFindings =
  | { measured: false }
  | {
      measured: true
      overlaps: [string, string][]
      /** Labels on a card, or on another label (`under` names it). */
      covered: (Ends & { label: string; card?: string; under?: string })[]
      /** Arrows that pass behind a card they do not join. */
      behind: (Ends & { card: string })[]
      /** Text broken into lines of a character or two (a table cell, a chip): the first of each card. */
      squeezed: { card: string; text: string }[]
      /** Cards whose content is wider than they are. */
      cut: string[]
    }

/**
 * Runs in the board's page (its own world, where its script's `data` and `cards` are), once it is laid out.
 * Measured on screen, at the zoom shown. Resolves to BoardFindings.
 */
export const BOARD_CHECK = `(async () => {
  await document.fonts?.ready
  await new Promise((r) => setTimeout(r, 60))
  const hit = (a, b) => a.left < b.right - 2 && b.left < a.right - 2 && a.top < b.bottom - 2 && b.top < a.bottom - 2
  const list = [...cards.values()].map((v) => ({ id: v.card.id, el: v.el, r: v.el.getBoundingClientRect() }))
  if (!list.length || list.every((c) => !c.r.width)) return { measured: false }
  const overlaps = []
  list.forEach((a, i) => list.slice(i + 1).forEach((b) => { if (hit(a.r, b.r)) overlaps.push([a.id, b.id]) }))
  // The arrows in the order they are drawn (one <g> each in #links).
  const drawn = (data.links || []).filter((l) => cards.has(l.from) && cards.has(l.to) && l.from !== l.to)
  const pills = [...document.querySelectorAll('#labels g')].map((g) => {
    const label = g.textContent, l = drawn.find((x) => x.label === label) || {}
    return { label, from: l.from, to: l.to, r: g.querySelector('rect').getBoundingClientRect() }
  })
  const covered = []
  pills.forEach((p, i) => {
    const card = list.find((c) => hit(p.r, c.r))
    const other = pills.find((q, j) => j > i && hit(p.r, q.r))
    if (card) covered.push({ label: p.label, from: p.from, to: p.to, card: card.id })
    else if (other) covered.push({ label: p.label, from: p.from, to: p.to, under: other.label })
  })
  const behind = []
  ;[...document.querySelectorAll('#links g')].forEach((g, i) => {
    const p = g.querySelector('path'), m = p && p.getScreenCTM(), l = drawn[i]
    if (!p || !m || !l) return
    const n = p.getTotalLength()
    const card = list.find((c) => c.id !== l.from && c.id !== l.to && [0.2, 0.35, 0.5, 0.65, 0.8].some((t) => {
      const q = p.getPointAtLength(n * t), x = q.x * m.a + m.e, y = q.y * m.d + m.f
      return x > c.r.left + 2 && x < c.r.right - 2 && y > c.r.top + 2 && y < c.r.bottom - 2
    }))
    if (card) behind.push({ from: l.from, to: l.to, card: card.id })
  })
  const squeezed = []
  for (const c of list) {
    const walk = document.createTreeWalker(c.el, NodeFilter.SHOW_TEXT)
    for (let node; (node = walk.nextNode()); ) {
      const text = node.textContent.trim()
      if (text.length < 2 || node.parentElement.closest('svg, pre')) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size
      if (lines >= 2 && text.length / lines < 3) { squeezed.push({ card: c.id, text: text.slice(0, 24) }); break }
    }
  }
  const cut = list.filter((c) => { const b = c.el.querySelector('.body'); return b && b.scrollWidth > b.clientWidth + 2 }).map((c) => c.id)
  return { measured: true, overlaps, covered, behind, squeezed, cut }
})()`

/** Whether the board drawn at `after` (ms since the epoch) is the page loaded, with its script run. */
export const boardLoaded = (after: number) =>
  `performance.timeOrigin >= ${Number(after) || 0} && document.readyState === 'complete' && typeof cards === 'object' && typeof data === 'object'`

const q = (s: string | undefined) => `"${s ?? "?"}"`

/** What the agent is told: one line for each thing to fix, and how. */
export function boardReport(f: BoardFindings): string {
  if (!f.measured) return "The board was not checked: the preview is not on screen."
  const lines: string[] = []
  for (const [a, b] of f.overlaps) lines.push(`- Cards ${q(a)} and ${q(b)} overlap.`)
  for (const c of f.covered) {
    const on = c.card ? `card ${q(c.card)}` : `the label ${q(c.under)}`
    lines.push(`- The label ${q(c.label)} (${c.from} → ${c.to}) sits on ${on} and cannot be read: shorten it, or leave the arrow out if nearness says it.`)
  }
  for (const b of f.behind) lines.push(`- The arrow ${b.from} → ${b.to} passes behind card ${q(b.card)}: list the cards so the arrow's ends are next to each other, or leave it out.`)
  for (const s of f.squeezed) lines.push(`- In card ${q(s.card)}, ${q(s.text)} is squeezed a character or two to a line: fewer or shorter columns, a wider card (w), or split the card.`)
  for (const id of f.cut) lines.push(`- Card ${q(id)} holds something wider than itself, cut off at its edge: give it a w, or make what is inside narrower.`)
  if (!lines.length) return "Checked the board as shown: nothing overlaps, is squeezed or is cut off."
  return `Checked the board as shown, and these show badly:\n${lines.join("\n")}\nDraw it again with the same name to fix them.`
}
