// A whiteboard an agent draws to explain something: cards of HTML (notes, diagrams, mock-ups)
// on a canvas that pans and zooms, with arrows between them. One file, nothing loaded from
// elsewhere, so it opens in yagura's preview (or any browser) as it is.

export type Card = {
  /** Keeps the card's place (as the user arranged it) when the board is drawn again. */
  id: string
  title?: string
  /** HTML: text, lists, tables, inline SVG for diagrams, a mock-up of a screen with inline styles. */
  html?: string
  /** Plain text, shown as written (used when there is no html). */
  text?: string
  x?: number
  y?: number
  /** Width in px. Left out, the card is as wide as its content needs (text wraps at about 360px). */
  w?: number
  color?: "yellow" | "blue" | "green" | "pink" | "purple" | "gray" | "white"
  /** The column, lane or section the card belongs to (layouts groups, lanes and grid), in the order first named. */
  group?: string
  /** When it happened or happens (layout timeline): a date, a version, "Day 2". */
  when?: string
}
export type Link = { from: string; to: string; label?: string }
/**
 * How the cards are laid out, by what the board holds. auto: by the arrows (a flow runs across, the rest in rows).
 * doc: one readable column, a note read top to bottom. groups: a column under a heading for each group (options
 * side by side, categories, a kanban). lanes: a row for each group (who does what), arrows across in order.
 * grid: tiles of one size, sections by group (a cheat sheet, a catalogue). mindmap: the first card in the middle,
 * the rest branching off it (links say which card hangs from which). timeline: cards along a time axis, by when.
 */
export const BOARD_LAYOUTS = ["auto", "doc", "groups", "lanes", "grid", "mindmap", "timeline"] as const
export type Layout = (typeof BOARD_LAYOUTS)[number]
/** How a board looks; the user's own choice (the button on the board) comes before the one it was drawn with. */
export type Theme = "note" | "ink" | "draft"
export type Board = { title: string; cards: Card[]; links?: Link[]; layout?: Layout }

// What agents are told about making a board (its rules, and the parts styled below) is in board-parts.ts.
export { BOARD_GUIDE } from "./board-parts.ts"

/** A board's file name: its name in lower case, letters and digits joined by hyphens. */
export function boardSlug(name: string): string {
  const s = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
  return s || "board"
}

/** JSON that can sit inside a <script> element whatever its text holds. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)

/** The board as a page. `key` names where the user's arrangement is kept (the same board drawn again finds it). */
export function boardHtml(board: Board, key: string, theme: Theme = "note"): string {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width" />
<title>${escapeHtml(board.title)}</title>
<style>
  /* Tokens. A theme changes these and little else (see the end of this sheet). */
  :root { --ink: #1f2430; --dim: #667085; --line: #dfe2e8; --paper: #f6f5f1; --dot: #d9d6cc; --arrow: #7d8494;
    --surface: #ffffff; --rule: rgba(20, 24, 40, 0.09); --wash: rgba(20, 24, 40, 0.055); --radius: 12px; --small: 8px;
    --shadow: 0 1px 2px rgba(20, 24, 40, 0.05), 0 8px 22px rgba(20, 24, 40, 0.07);
    --font: system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif; --mono: ui-monospace, "SF Mono", Menlo, monospace;
    --ok: #1f8f5a; --warn: #b7791f; --bad: #c8372d; --info: #2f6fd0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: var(--paper); color: var(--ink);
    font: 14px/1.55 var(--font); -webkit-font-smoothing: antialiased; }
  #view { position: fixed; inset: 0; cursor: grab; touch-action: none;
    background-image: radial-gradient(var(--dot) 1px, transparent 1px); background-size: 22px 22px; }
  #view.panning { cursor: grabbing; }
  #world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
  /* Arrows are drawn under the cards and led round them, never through; their labels sit on top, clear of every card. */
  #links, #labels { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; }
  #labels { z-index: 5; }
  #links g path { fill: none; stroke: var(--arrow); stroke-width: 1.6; }
  #links marker path { fill: var(--arrow); stroke: none; }
  #labels rect { fill: var(--paper); stroke: var(--line); }
  #labels text { font-size: 12px; font-weight: 600; fill: var(--dim); }
  /* What a layout draws besides the cards, under everything: a group's column and heading, a lane, a time axis. */
  #marks, #ties { position: absolute; left: 0; top: 0; pointer-events: none; }
  #ties { overflow: visible; }
  .mark { position: absolute; }
  .mark.panel { background: var(--wash); border-radius: calc(var(--radius) + 6px); }
  .mark.head { font-size: 13px; font-weight: 700; color: var(--dim); line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mark.head.section { font-size: 15px; color: var(--ink); border-bottom: 1px solid var(--line); }
  .mark.lane { background: var(--wash); border-radius: var(--radius); }
  .mark.lane b { position: absolute; left: 16px; top: 50%; transform: translateY(-50%); width: 104px; font-size: 13px; color: var(--dim); overflow-wrap: anywhere; }
  .mark.lane.down b { left: 12px; right: 12px; top: 14px; width: auto; transform: none; text-align: center; }
  .mark.axis { background: var(--arrow); border-radius: 2px; }
  .mark.dot { width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; background: var(--surface); border: 3px solid var(--s1); }
  .mark.when { transform: translate(-50%, -50%); font-size: 12px; font-weight: 700; line-height: 20px; padding: 0 9px; white-space: nowrap;
    background: var(--paper); border: 1px solid var(--line); border-radius: 11px; }
  .mark.when.side { transform: translate(-100%, -50%); }
  #ties path { fill: none; stroke: var(--arrow); stroke-width: 1.4; stroke-dasharray: 3 4; }
  #ties path.branch { stroke: var(--c, var(--arrow)); stroke-width: 3; stroke-dasharray: none; stroke-linecap: round; opacity: 0.85; }
  #ties path.branch.deep { stroke-width: 2; }
  :root .card.root > h2 { font-size: 17px; }
  .card.root { border: 2px solid var(--hue); }

  /* Cards: a tint and an edge of the same hue. */
  /* A card's colour is one hue; a theme decides how it shows (a tint, a bar, a tab). */
  .card { --hue: #8a909c; --bg: var(--surface); --edge: var(--line); position: absolute; width: max-content; min-width: 200px; max-width: 680px;
    background: var(--bg); border: 1px solid var(--edge); border-radius: var(--radius); box-shadow: var(--shadow); cursor: default; }
  .card[data-color=yellow] { --hue: #c9a11a; }
  .card[data-color=blue] { --hue: #3d7fdc; }
  .card[data-color=green] { --hue: #2f9e63; }
  .card[data-color=pink] { --hue: #d9527a; }
  .card[data-color=purple] { --hue: #8a63d6; }
  .card[data-color=gray] { --hue: #8a909c; }
  .card:not([data-color=white]) { --bg: color-mix(in srgb, var(--hue) 13%, var(--surface)); --edge: color-mix(in srgb, var(--hue) 38%, var(--surface)); }
  .card > h2 { margin: 0; padding: 12px 16px 4px; font-size: 14.5px; line-height: 1.35; font-weight: 700; letter-spacing: 0.01em; cursor: move; user-select: none; }
  .card > .body { padding: 8px 16px 16px; overflow-wrap: break-word; word-break: auto-phrase; }
  .card > .body.text { white-space: pre-wrap; max-width: 392px; }
  .card > .body > :first-child { margin-top: 0; }
  .card > .body > :last-child { margin-bottom: 0; }
  .card.dragging { box-shadow: 0 12px 34px rgba(20, 24, 40, 0.18); z-index: 10; }
  .card:not(:has(> h2)) { cursor: move; }
  .card:not(:has(> h2)) > .body { padding-top: 14px; }
  /* Running text keeps a readable measure; tables, diagrams and mock-ups take the room they need. */
  .card p, .card ul, .card ol, .card dl, .card .callout { max-width: 360px; margin: 0 0 10px; }
  .card ul, .card ol { padding-left: 1.4em; }
  .card li + li { margin-top: 3px; }
  .card h3 { font-size: 13px; margin: 12px 0 4px; }
  .card pre, .card code { font: 12px/1.5 var(--mono); }
  .card code { background: var(--wash); padding: 1px 5px; border-radius: 4px; }
  .card pre { background: var(--wash); padding: 10px 12px; border-radius: var(--small); overflow: auto; max-width: 520px; margin: 0 0 10px; }
  .card pre code { background: none; padding: 0; }
  .card img, .card svg { max-width: 100%; height: auto; display: block; }
  .card .muted { color: var(--dim); font-size: 12.5px; }

  /* Tables: rules between rows only; headings and short cells stay on one line. */
  .card table { border-collapse: collapse; margin: 0 0 10px; background: color-mix(in srgb, var(--surface) 55%, transparent); border-radius: var(--small); overflow: hidden; }
  .card th, .card td { padding: 7px 12px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--rule); max-width: 300px; }
  .card tr:last-child > td { border-bottom: 0; }
  .card th { font-size: 12px; font-weight: 700; color: var(--dim); white-space: nowrap; background: var(--wash); }
  .card td.short, .card td:first-child { white-space: nowrap; }
  /* A phrase longer than its column may break inside it, as a last resort: else a table of long Japanese phrases
     could not be narrower than all of them side by side, and would stick out of a card kept to the pane's width. */
  .card th, .card td { overflow-wrap: anywhere; }
  .card td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }

  /* The parts a card is built from (listed for agents in board-parts.ts; a test holds the two together). */
  .chip { display: inline-block; padding: 1px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; line-height: 1.6; white-space: nowrap;
    color: var(--c, var(--dim)); background: color-mix(in srgb, var(--c, var(--dim)) 13%, var(--surface)); border: 1px solid color-mix(in srgb, var(--c, var(--dim)) 30%, var(--surface)); }
  .ok { --c: var(--ok); } .warn { --c: var(--warn); } .bad { --c: var(--bad); } .info { --c: var(--info); }
  .callout { padding: 9px 12px; border-radius: var(--small); border-left: 3px solid var(--c, var(--info)); background: color-mix(in srgb, var(--c, var(--info)) 9%, var(--surface)); }
  ol.steps { list-style: none; padding: 0; counter-reset: step; }
  ol.steps > li { counter-increment: step; position: relative; padding-left: 34px; min-height: 24px; }
  ol.steps > li + li { margin-top: 9px; }
  ol.steps > li::before { content: counter(step); position: absolute; left: 0; top: -1px; width: 23px; height: 23px; border-radius: 50%;
    display: grid; place-items: center; font-size: 12px; font-weight: 700; color: var(--surface); background: var(--dim); }
  .flow { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 0; margin: 0 0 10px; }
  .flow > * { padding: 6px 12px; border-radius: var(--small); background: var(--surface); border: 1px solid color-mix(in srgb, var(--ink) 22%, transparent); font-weight: 600; font-size: 13px; white-space: nowrap; }
  .flow > * + *::before { content: '→'; display: inline-block; width: 26px; margin-left: -39px; margin-right: 13px; text-align: center; color: var(--arrow); font-weight: 400; }
  .flow > * + * { margin-left: 26px; }
  dl.kv { display: grid; grid-template-columns: max-content 1fr; gap: 5px 14px; }
  dl.kv dt { color: var(--dim); font-size: 12.5px; white-space: nowrap; }
  dl.kv dd { margin: 0; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
  /* Notes and diagrams. */
  .card .lead { font-size: 16px; line-height: 1.55; font-weight: 600; max-width: 400px; }
  /* A note read down one column: its cards are wide, so a line may be longer (still about 34 characters of Japanese). */
  [data-layout=doc] .card :is(p, ul, ol, dl, .callout, blockquote, figcaption, .lead) { max-width: 34em; }
  .card figure { margin: 0 0 10px; }
  .card figcaption { margin-top: 6px; color: var(--dim); font-size: 12.5px; max-width: 420px; }
  .parts { display: flex; margin: 0 0 10px; border-radius: var(--small); overflow: hidden; border: 1px solid var(--rule); }
  .parts > * { flex: 1 1 0; padding: 8px 12px; font-weight: 700; font-size: 13px; white-space: nowrap; background: color-mix(in srgb, var(--p, var(--info)) 16%, var(--surface)); border-left: 1px solid var(--rule); }
  .parts > :first-child { border-left: 0; }
  .parts > :nth-child(4n + 2) { --p: var(--ok); } .parts > :nth-child(4n + 3) { --p: var(--warn); } .parts > :nth-child(4n + 4) { --p: var(--bad); }
  .parts small { display: block; font-weight: 400; font-size: 12px; color: var(--dim); white-space: normal; }
  /* A sequence diagram, drawn from ol.seq by the script below (as a plain list until then). */
  svg.seq { margin: 0 0 10px; overflow: visible; }
  svg.seq .actor rect { fill: var(--surface); stroke: color-mix(in srgb, var(--ink) 35%, transparent); }
  svg.seq .actor text { font-weight: 700; font-size: 13px; fill: var(--ink); }
  svg.seq .life { stroke: color-mix(in srgb, var(--ink) 22%, transparent); stroke-dasharray: 4 4; }
  svg.seq .msg line { stroke: var(--ink); stroke-width: 1.4; }
  svg.seq .msg.back line { stroke-dasharray: 5 4; stroke: var(--dim); }
  svg.seq .msg text, svg.seq .self text { font-size: 12.5px; fill: var(--ink); }
  svg.seq .msg.back text { fill: var(--dim); }
  svg.seq .msg text.n, svg.seq .self text.n { font-size: 11px; font-weight: 700; fill: var(--surface); }
  svg.seq .dot { fill: var(--dim); }
  svg.seq .self rect { fill: color-mix(in srgb, var(--warn) 14%, var(--surface)); stroke: color-mix(in srgb, var(--warn) 40%, var(--surface)); }
  svg.seq marker path { fill: var(--ink); }

  .card blockquote { margin: 0 0 10px; padding: 2px 0 2px 12px; border-left: 3px solid var(--rule); color: var(--dim); max-width: 360px; }
  .card kbd { font: 11.5px var(--mono); padding: 1px 6px; border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; background: var(--surface); }
  pre.diff span { display: block; padding: 0 4px; margin: 0 -4px; border-radius: 3px; }
  pre.diff .add { background: color-mix(in srgb, var(--ok) 18%, transparent); }
  pre.diff .del { background: color-mix(in srgb, var(--bad) 16%, transparent); }
  .cols.three { grid-template-columns: repeat(3, 1fr); }
  .card .cols p { max-width: none; }

  /* Data. */
  .stats { display: flex; flex-wrap: wrap; gap: 6px 22px; margin: 0 0 10px; }
  .stats > * { display: flex; flex-direction: column; font-size: 12.5px; color: var(--dim); }
  .stats b { font-size: 26px; line-height: 1.25; color: var(--ink); font-variant-numeric: tabular-nums; }
  .bars { display: grid; gap: 7px; min-width: 280px; margin: 0 0 10px; }
  .bars > * { display: grid; grid-template-columns: minmax(64px, max-content) 1fr max-content; gap: 10px; align-items: center; font-size: 12.5px; }
  .bars i { height: 10px; border-radius: 5px; background: linear-gradient(to right, var(--c, var(--info)) calc(var(--v, 0) * 1%), var(--wash) 0); }
  .bars b { font-variant-numeric: tabular-nums; }
  .swatches { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 10px; }
  .swatches > * { display: grid; gap: 4px; font-size: 12px; line-height: 1.35; color: var(--dim); }
  .swatches > *::before { content: ''; width: 56px; height: 34px; border-radius: 6px; background: var(--c); border: 1px solid var(--rule); }
  /* Charts, drawn from table.chart by the script below (a table until then). A series keeps its hue, in this order (checked for
     colour blindness against the light and the dark surface); text stays in the ink colours, the hue is on the mark beside it. */
  :root { --s1: #2a78d6; --s2: #eb6834; --s3: #1baf7a; --s4: #eda100; --s5: #e87ba4; --s6: #008300; }
  .s1 { --c: var(--s1); } .s2 { --c: var(--s2); } .s3 { --c: var(--s3); } .s4 { --c: var(--s4); } .s5 { --c: var(--s5); } .s6 { --c: var(--s6); }
  figure.chart { margin: 0 0 10px; }
  svg.chart { overflow: visible; }
  svg.chart text { font-size: 11.5px; fill: var(--dim); font-variant-numeric: tabular-nums; }
  svg.chart .grid { stroke: var(--rule); }
  svg.chart .base { stroke: color-mix(in srgb, var(--ink) 28%, transparent); }
  svg.chart text.value { fill: var(--ink); font-weight: 600; }
  svg.chart .hit { fill: transparent; }
  svg.chart.line .series { fill: none; stroke: var(--c); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
  svg.chart.line .wash { fill: var(--c); opacity: 0.1; }
  svg.chart.line .end { fill: var(--c); stroke: var(--bg); stroke-width: 2; }
  svg.chart.column .bar, svg.chart.share .bar { fill: var(--c); }
  svg.chart.share text.in, svg.chart.pie text.in { fill: #fff; font-weight: 700; }
  svg.chart.share text.in.s4, svg.chart.pie text.in.s4 { fill: #0b0b0b; }
  /* A ring: the slices apart by a line of the card's own colour, the total in the middle, the names beside it. */
  svg.chart.pie .slice { fill: var(--c); stroke: var(--bg); stroke-width: 2; stroke-linejoin: round; }
  svg.chart.pie .key { fill: var(--c); }
  svg.chart.pie text.total { fill: var(--ink); font-size: 15px; font-weight: 700; }
  svg.chart.pie text.name { fill: var(--ink); font-size: 12.5px; }
  .legend { display: flex; flex-wrap: wrap; gap: 3px 14px; margin-top: 6px; font-size: 12px; color: var(--dim); }
  .legend > *::before { content: ''; display: inline-block; width: 10px; height: 10px; margin-right: 6px; border-radius: 3px; background: var(--c); vertical-align: -1px; }
  .spark { display: block; margin-top: 3px; }
  .spark svg { overflow: visible; }
  .spark polyline { fill: none; stroke: var(--dim); stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
  .spark circle { fill: var(--s1); stroke: var(--bg); stroke-width: 1.5; }
  /* A heat map: the script gives each number --p, how big it is among the others (8 to 85). */
  .card table.heat td:not(:first-child) { text-align: center; font-variant-numeric: tabular-nums; background: color-mix(in oklab, var(--s1) calc(var(--p, 0) * 1%), var(--surface)); }
  .card table.heat td.hot { color: #fff; font-weight: 600; }

  /* More diagrams. */
  .layers { display: grid; gap: 5px; width: max-content; min-width: 240px; max-width: 100%; margin: 0 0 10px; }
  .layers > * { padding: 8px 14px; text-align: center; font-weight: 600; font-size: 13px; border-radius: var(--small); background: var(--surface); border: 1px solid color-mix(in srgb, var(--ink) 22%, transparent); }
  .layers small { display: block; font-weight: 400; font-size: 12px; color: var(--dim); }
  .card ul.tree, .card ul.tree ul { list-style: none; margin: 0; padding: 0; max-width: none; }
  .card ul.tree { font: 12.5px/1.9 var(--mono); margin-bottom: 10px; }
  .card ul.tree ul { padding-left: 8px; }
  .card ul.tree li { margin: 0; }
  .card ul.tree ul > li { position: relative; padding-left: 18px; }
  .card ul.tree ul > li::before { content: ''; position: absolute; left: 0; top: 0; height: 0.95em; width: 12px; border-left: 1px solid var(--arrow); border-bottom: 1px solid var(--arrow); }
  .card ul.tree ul > li:not(:last-child)::after { content: ''; position: absolute; left: 0; top: 0; bottom: 0; border-left: 1px solid var(--arrow); }
  .card ol.timeline { list-style: none; margin: 0 0 10px 6px; padding: 0 0 0 20px; border-left: 2px solid var(--rule); }
  .card ol.timeline > li { position: relative; margin: 0; padding: 0 0 12px; }
  .card ol.timeline > li:last-child { padding-bottom: 0; }
  .card ol.timeline > li::before { content: ''; position: absolute; left: -27px; top: 5px; width: 10px; height: 10px; border-radius: 50%; background: var(--surface); border: 2px solid var(--dim); }
  .card ol.timeline > li > b:first-child { display: block; font-size: 12.5px; color: var(--dim); }
  .card ol.stepper { list-style: none; display: flex; flex-wrap: wrap; row-gap: 6px; margin: 0 0 10px; padding: 0; max-width: none; counter-reset: stepper; }
  .card ol.stepper > li { counter-increment: stepper; display: flex; align-items: center; gap: 7px; margin: 0; font-size: 12.5px; color: var(--dim); white-space: nowrap; }
  .card ol.stepper > li::before { content: counter(stepper); width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 700; border: 1.5px solid var(--dim); }
  .card ol.stepper > li:not(:last-child)::after { content: ''; width: 28px; height: 1.5px; margin: 0 8px 0 2px; background: color-mix(in srgb, var(--ink) 25%, transparent); }
  .card ol.stepper > li.done::before { content: '✓'; background: var(--ok); border-color: var(--ok); color: var(--surface); }
  .card ol.stepper > li.on { color: var(--ink); font-weight: 700; }
  .card ol.stepper > li.on::before { background: var(--ink); border-color: var(--ink); color: var(--surface); }
  /* A schedule, drawn from ol.gantt by the script below: a row a task, a column a period of data-scale. */
  div.gantt { display: grid; grid-template-columns: max-content repeat(var(--n), minmax(56px, 1fr)); min-width: 300px; margin: 0 0 10px; font-size: 12.5px; }
  div.gantt > div { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; min-height: 26px; }
  div.gantt > div > * { grid-row: 1; }
  div.gantt > div > span { padding-right: 12px; white-space: nowrap; }
  div.gantt s { align-self: stretch; text-decoration: none; border-left: 1px solid var(--rule); }
  div.gantt > .scale { min-height: 20px; color: var(--dim); font-size: 11.5px; }
  div.gantt > .scale s { padding-left: 6px; white-space: nowrap; }
  div.gantt i { height: 12px; margin: 0 3px; border-radius: 4px; background: var(--c, var(--s1)); }

  /* Decisions. */
  .options { display: flex; gap: 10px; align-items: stretch; margin: 0 0 10px; }
  .options > * { flex: 1 1 0; min-width: 150px; max-width: 240px; padding: 10px 12px; border-radius: var(--small); border: 1px solid color-mix(in srgb, var(--ink) 18%, transparent); background: color-mix(in srgb, var(--surface) 70%, transparent); }
  .options h4 { margin: 0 0 6px; font-size: 13.5px; }
  .options p { margin: 0; max-width: none; }
  .options > .pick { border: 2px solid var(--ok); background: var(--surface); }
  .options > .pick h4::after { content: '✓'; margin-left: 6px; color: var(--ok); }
  .card ul.pros, .card ul.cons { list-style: none; padding: 0; }
  .card ul.pros > li, .card ul.cons > li { position: relative; padding-left: 22px; }
  .card ul.pros > li::before, .card ul.cons > li::before { position: absolute; left: 2px; font-weight: 700; }
  .card ul.pros > li::before { content: '+'; color: var(--ok); }
  .card ul.cons > li::before { content: '−'; color: var(--bad); }
  /* Two axes, four corners: a thing at --x, --y (0 to 100) is a dot with its name under it. */
  .quadrant { position: relative; width: 320px; height: 236px; margin: 0 0 30px 22px; border: 1px solid var(--rule); border-radius: var(--small);
    background: linear-gradient(var(--rule), var(--rule)) center / 1px 100% no-repeat, linear-gradient(var(--rule), var(--rule)) center / 100% 1px no-repeat; }
  .quadrant::before, .quadrant::after { position: absolute; font-size: 12px; font-weight: 600; color: var(--dim); white-space: nowrap; }
  .quadrant::before { content: attr(data-y) ' →'; left: -22px; bottom: 0; writing-mode: sideways-lr; }
  .quadrant::after { content: attr(data-x) ' →'; right: 0; bottom: -22px; }
  /* Room under it for the x axis's name, even as a card's last part (whose margin the card otherwise drops). */
  .card .body .quadrant { margin-bottom: 30px; }
  .quadrant > em { position: absolute; font-style: normal; font-size: 11.5px; color: var(--dim); }
  .quadrant > em:nth-of-type(1) { left: 8px; top: 5px; } .quadrant > em:nth-of-type(2) { right: 8px; top: 5px; }
  .quadrant > em:nth-of-type(3) { left: 8px; bottom: 5px; } .quadrant > em:nth-of-type(4) { right: 8px; bottom: 5px; }
  .quadrant > span { position: absolute; left: calc(7% + var(--x, 50) * 0.86%); top: calc(93% - var(--y, 50) * 0.86%); transform: translate(-50%, -5px);
    padding-top: 13px; font-size: 12px; font-weight: 600; line-height: 1.3; white-space: nowrap; }
  .quadrant > span::before { content: ''; position: absolute; left: 50%; top: 0; width: 10px; height: 10px; margin-left: -5px; border-radius: 50%;
    background: var(--c, var(--s1)); box-shadow: 0 0 0 2px var(--bg); }

  /* A numbered mark on a mock-up, and the list that explains the marks. */
  .pin, .card ol.pins > li::before { display: inline-grid; place-items: center; width: 19px; height: 19px; border-radius: 50%; background: var(--bad); color: #fff; font-size: 11px; font-weight: 700; line-height: 1; }
  .pin { vertical-align: 1px; }
  .card ol.pins { list-style: none; padding: 0; counter-reset: pin; }
  .card ol.pins > li { counter-increment: pin; position: relative; padding-left: 28px; }
  .card ol.pins > li::before { content: counter(pin); position: absolute; left: 0; top: 1px; }

  /* A mock-up is a picture of a screen: it keeps its own light colours in every theme. */
  .mock { width: 300px; border: 1px solid #c9cedb; border-radius: 10px; background: #fff; color: #1f2430; overflow: hidden; box-shadow: 0 2px 8px rgba(20, 24, 40, 0.08); }
  .mock > .bar { padding: 6px 12px 6px 52px; font-size: 12px; color: var(--dim); background: #f1f2f5; border-bottom: 1px solid #dfe2e8; position: relative; }
  .mock > .bar::before { content: ''; position: absolute; left: 12px; top: 50%; width: 8px; height: 8px; margin-top: -4px; border-radius: 50%; background: #ee6a5f; box-shadow: 13px 0 #f5bd4f, 26px 0 #61c454; }
  .mock > :not(.bar) { margin: 12px; }
  .mock .field { border: 1px solid #c9cedb; border-radius: 6px; padding: 6px 10px; color: #8a90a0; }
  .mock .btn { display: inline-block; border: 1px solid #c9cedb; border-radius: 6px; padding: 6px 14px; font-weight: 600; text-align: center; }
  .mock .btn.primary { background: #3a63d8; border-color: #3a63d8; color: #fff; }
  .mock.phone { width: 236px; border: 6px solid #2a2f3a; border-radius: 26px; }
  .mock.phone > .bar { padding: 7px 12px; text-align: center; font-weight: 600; color: #1f2430; }
  .mock.phone > .bar::before { display: none; }
  .mock .row { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 9px 0; margin-top: 0; margin-bottom: 0; border-bottom: 1px solid #eceef2; }
  .mock .row:last-child { border-bottom: 0; }
  .mock .toggle { display: inline-block; flex: none; position: relative; width: 34px; height: 20px; border-radius: 10px; background: #c9cedb; vertical-align: -4px; }
  .mock .toggle::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25); }
  .mock .toggle.on { background: #3a63d8; }
  .mock .toggle.on::after { left: 16px; }
  .mock .check, .mock .radio { display: inline-block; position: relative; width: 16px; height: 16px; margin: 0 6px 0 2px; border: 1.5px solid #9aa2b5; border-radius: 4px; vertical-align: -3px; }
  .mock .radio { border-radius: 50%; }
  .mock .check.on { background: #3a63d8; border-color: #3a63d8; }
  .mock .check.on::after { content: '✓'; position: absolute; inset: 0; display: grid; place-items: center; color: #fff; font-size: 11px; line-height: 1; }
  .mock .radio.on { border-color: #3a63d8; }
  .mock .radio.on::after { content: ''; position: absolute; inset: 3px; border-radius: 50%; background: #3a63d8; }
  .mock .select { display: inline-block; position: relative; padding: 6px 28px 6px 10px; border: 1px solid #c9cedb; border-radius: 6px; }
  .mock .select::after { content: '▾'; position: absolute; right: 9px; color: #667085; }
  .mock .tabs { display: flex; gap: 2px; margin-top: 0; border-bottom: 1px solid #dfe2e8; }
  .mock .tabs > * { padding: 7px 12px; font-size: 13px; color: #667085; }
  .mock .tabs > .on { margin-bottom: -1px; color: #1f2430; font-weight: 600; border-bottom: 2px solid #3a63d8; }
  .mock .img { display: grid; place-items: center; min-height: 72px; border-radius: 6px; color: #667085; font-size: 12px;
    background: repeating-linear-gradient(45deg, #eef0f4, #eef0f4 8px, #e4e7ed 8px, #e4e7ed 16px); }

  /* The title comes first: it keeps its line whole, and the buttons go to the right of it, or under it when there is no room. */
  header { position: fixed; left: 0; right: 0; top: 0; padding: 9px 12px; display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; z-index: 20;
    /* A bar of its own, so cards scrolled up under it do not show through the title. */
    background: color-mix(in srgb, var(--paper) 86%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid var(--line); }
  header h1 { margin: 0; font-size: 15px; line-height: 1.4; max-width: 100%; overflow-wrap: anywhere; }
  header .tools { display: flex; gap: 6px; align-items: center; margin-left: auto; white-space: nowrap; }
  header button { font: 12px var(--font); color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: min(6px, var(--radius)); padding: 3px 9px; cursor: pointer; }
  header .zoom { color: var(--dim); font: 12px var(--mono); min-width: 4ch; text-align: center; }

  /* ── Themes ──
     note  (the default) sticky notes on paper: a card is tinted with its colour.
     ink   yagura's own look, for a board beside a dark workspace: panels with hairlines, square corners,
           one typeface; a card's colour is a bar along its top, so the board stays calm and colour means something.
     draft a drafting sheet: ruled grid, no shadows, blue-black ink; a card's colour is the tab its title sits on. */
  [data-theme=ink] { --ink: #dfe3ea; --dim: #8d95a6; --line: #2b303b; --paper: #0d0f13; --dot: #232732; --arrow: #6f7890;
    --surface: #161920; --rule: rgba(255, 255, 255, 0.08); --wash: rgba(255, 255, 255, 0.06); --radius: 3px; --small: 2px; --shadow: none;
    --font: "JetBrains Mono Variable", "JetBrains Mono", "Zen Kaku Gothic New", "Hiragino Sans", ui-monospace, sans-serif;
    --ok: #5fd39a; --warn: #e6b450; --bad: #ff7b72; --info: #79b8ff; }
  [data-theme=ink] .card { --bg: var(--surface); --edge: var(--line); border-top: 2px solid var(--hue); }
  [data-theme=ink] .card[data-color=white] { --hue: #4a5162; }
  [data-theme=ink] .card > h2 { font-size: 13px; letter-spacing: 0.02em; }
  [data-theme=ink] .card[data-color=yellow] { --hue: #e6b450; } [data-theme=ink] .card[data-color=blue] { --hue: #79b8ff; }
  [data-theme=ink] .card[data-color=green] { --hue: #5fd39a; } [data-theme=ink] .card[data-color=pink] { --hue: #ff8fa3; }
  [data-theme=ink] .card[data-color=purple] { --hue: #b392f0; }
  [data-theme=ink] body { font-size: 13px; }
  /* The same hues, stepped for the dark surface; a heat map's darkest cell stays light enough to read on. */
  [data-theme=ink] { --s1: #3987e5; --s2: #d95926; --s3: #199e70; --s4: #c98500; --s5: #d55181; --s6: #0ca30c; }
  [data-theme=ink] svg.chart.share text.in.s4, [data-theme=ink] svg.chart.pie text.in.s4 { fill: #fff; }
  [data-theme=ink] .card table.heat td:not(:first-child) { background: color-mix(in oklab, var(--s1) calc(var(--p, 0) * 0.7%), var(--surface)); }
  [data-theme=ink] .card table.heat td.hot { color: inherit; }

  [data-theme=draft] { --ink: #16233b; --dim: #5b6a85; --line: #b9c6dc; --paper: #f3f6fb; --dot: #dbe3f0; --arrow: #3b5b93;
    --surface: #ffffff; --rule: rgba(22, 35, 59, 0.12); --wash: rgba(22, 35, 59, 0.05); --radius: 2px; --small: 2px; --shadow: none; }
  [data-theme=draft] #view { background-image: linear-gradient(var(--dot) 1px, transparent 1px), linear-gradient(90deg, var(--dot) 1px, transparent 1px); }
  [data-theme=draft] .card { --bg: var(--surface); --edge: #8fa3c4; border-width: 1.5px; }
  [data-theme=draft] .card > h2 { display: inline-block; margin: -1.5px 0 0 -1.5px; padding: 5px 14px; font-size: 13px;
    color: #fff; background: var(--hue); border-radius: 2px 0 6px 0; }
  [data-theme=draft] .card[data-color=white] > h2 { background: #16233b; }
  [data-theme=draft] .card > .body { padding-top: 12px; }
  [data-theme=draft] #links g path { stroke-width: 1.4; }
</style>
<header>
  <h1 id="title"></h1>
  <div class="tools">
  <button id="fit" type="button" title="Show the whole board (F). Drag the background to move around, ⌘+scroll to zoom, drag a card by its title">Fit</button>
  <button id="out" type="button" title="Zoom out (−)">−</button>
  <span class="zoom" id="zoom"></span>
  <button id="in" type="button" title="Zoom in (+)">+</button>
  <button id="reset" type="button" title="Put the cards back where the agent placed them">Rearrange</button>
  <button id="theme" type="button" title="Change how boards look (kept for every board)"></button>
  </div>
</header>
<div id="view"><div id="world"><div id="marks"></div><svg id="ties"></svg><svg id="links"><defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" /></marker></defs></svg><svg id="labels"></svg></div></div>
<script type="application/json" id="data">${scriptJson({ ...board, key, theme })}</script>
<script>
  const data = JSON.parse(document.getElementById('data').textContent)
  const $ = (id) => document.getElementById(id)
  const view = $('view'), world = $('world'), svg = $('links')
  // (a board drawn again in another layout starts afresh: where the user put a card in one says nothing for another)
  const KEEP = 'yagura-board:' + data.key + (data.layout && data.layout !== 'auto' ? ':' + data.layout : '')
  const kept = (() => { try { return JSON.parse(localStorage.getItem(KEEP) || '{}') } catch { return {} } })()
  const keep = () => { try { localStorage.setItem(KEEP, JSON.stringify(kept)) } catch {} }
  $('title').textContent = data.title
  document.title = data.title
  // ── theme: the user's choice, kept for every board, else the one the board was drawn with ──
  const THEMES = { note: 'Note', ink: 'Ink', draft: 'Draft' }
  const chosen = (() => { try { return localStorage.getItem('yagura-board-theme') } catch { return null } })()
  let theme = THEMES[chosen] ? chosen : THEMES[data.theme] ? data.theme : 'note'
  const applyTheme = () => { document.documentElement.dataset.theme = theme; $('theme').textContent = 'Theme: ' + THEMES[theme] }
  applyTheme()
  // Japanese breaks between phrases, not in the middle of a word (word-break: auto-phrase needs the language).
  if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(JSON.stringify(data))) document.documentElement.lang = 'ja'
  document.documentElement.dataset.layout = data.layout || 'auto'

  // ── drawings made from what a card's HTML says (a list, a table) ──
  const SVG = 'http://www.w3.org/2000/svg'
  const make = (name, attrs, parent, text) => {
    const el = document.createElementNS(SVG, name)
    for (const k in attrs) el.setAttribute(k, attrs[k])
    if (text != null) el.textContent = text
    parent.append(el)
    return el
  }
  /** About how wide a text is drawn at 12-13px: 13px a full-width character, 7.2 another. */
  const wide = (t) => [...String(t)].reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 13 : 7.2), 0)

  // ── sequence diagrams: ol.seq (actors, and who tells whom what, in order) becomes a drawing ──
  function drawSequence(list) {
    const steps = [...list.children].map((li) => ({ from: li.dataset.from, to: li.dataset.to, at: li.dataset.at, back: li.classList.contains('back'), text: li.textContent.trim() }))
    const actors = (list.dataset.actors || '').split('|').map((a) => a.trim()).filter(Boolean)
    for (const st of steps) for (const a of [st.from, st.to, st.at]) if (a && !actors.includes(a)) actors.push(a)
    if (!actors.length || !steps.length) return
    // Lifelines far enough apart for the longest message between neighbours.
    const longest = Math.max(120, ...steps.filter((st) => st.from && st.to).map((st) => (wide(st.text) + 50) / Math.max(1, Math.abs(actors.indexOf(st.from) - actors.indexOf(st.to)))))
    const gap = Math.min(300, longest), pad = Math.max(60, ...actors.map((a) => wide(a) / 2 + 16)), row = 46, top = 46
    const x = (a) => pad + actors.indexOf(a) * gap
    const noteW = (st) => wide(st.text) + 50
    const width = Math.max(pad * 2 + (actors.length - 1) * gap, ...steps.filter((st) => st.at).map((st) => noteW(st) + 8))
    const height = top + steps.length * row + 14
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('class', 'seq')
    svg.setAttribute('width', width)
    svg.setAttribute('height', height)
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
    const id = 'seq-' + Math.random().toString(36).slice(2, 8)
    const marker = make('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, make('defs', {}, svg))
    make('path', { d: 'M0 0L10 5L0 10z' }, marker)
    for (const a of actors) {
      make('line', { class: 'life', x1: x(a), y1: 30, x2: x(a), y2: height - 4 }, svg)
      const g = make('g', { class: 'actor' }, svg)
      const w = wide(a) + 26
      make('rect', { x: x(a) - w / 2, y: 2, width: w, height: 28, rx: 6 }, g)
      make('text', { x: x(a), y: 16, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g, a)
    }
    steps.forEach((st, i) => {
      const y = top + i * row + 26
      if (st.at) {
        const g = make('g', { class: 'self' }, svg)
        // On its actor's line, but never outside the drawing.
        const w = noteW(st), left = Math.min(width - w - 4, Math.max(4, x(st.at) - w / 2))
        make('rect', { x: left, y: y - 22, width: w, height: 28, rx: 6 }, g)
        make('circle', { class: 'dot', cx: left + 16, cy: y - 8, r: 9 }, g)
        make('text', { class: 'n', x: left + 16, y: y - 8, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g, i + 1)
        make('text', { x: left + 30, y: y - 8, 'dominant-baseline': 'central' }, g, st.text)
        return
      }
      if (!st.from || !st.to) return
      const a = x(st.from), b = x(st.to), dir = b >= a ? 1 : -1
      const g = make('g', { class: 'msg' + (st.back ? ' back' : '') }, svg)
      make('line', { x1: a + dir * 12, y1: y, x2: b - dir * 2, y2: y, 'marker-end': 'url(#' + id + ')' }, g)
      make('circle', { class: 'dot', cx: a, cy: y, r: 9 }, g)
      make('text', { class: 'n', x: a, y: y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g, i + 1)
      make('text', { x: (a + b) / 2 + dir * 6, y: y - 9, 'text-anchor': 'middle' }, g, st.text)
    })
    list.replaceWith(svg)
  }

  // ── charts: table.chart (a column of names, then a column of numbers a series) becomes a line, columns, or one bar in parts ──
  /** A number as written in a cell: "$1,200", "72%", "−3". */
  const num = (t) => { const v = parseFloat(String(t).replace(/[−–]/g, '-').replace(/[^0-9.-]/g, '')); return Number.isFinite(v) ? v : null }
  /** What a value is written with ($40, 72%, 40 ms), so the axis says it the same way. */
  const unitOf = (t) => { const m = /^([^0-9-]*)-?[0-9][0-9,.]*(.*)$/.exec(String(t).trim().replace(/[−–]/g, '-')); return m ? { pre: m[1], post: m[2].trimEnd() } : { pre: '', post: '' } }
  const fmt = (v, u) => {
    const a = Math.abs(v)
    const s = a >= 1e9 ? +(a / 1e9).toFixed(1) + 'B' : a >= 1e6 ? +(a / 1e6).toFixed(1) + 'M' : a >= 1e4 ? +(a / 1e3).toFixed(1) + 'K' : (+a.toFixed(2)).toLocaleString('en')
    return (v < 0 ? '−' : '') + u.pre + s + u.post
  }
  /** Round ticks over lo..hi: about four steps of 1, 2, 2.5 or 5 times a power of ten. */
  function niceScale(lo, hi) {
    if (hi === lo) hi = lo + (Math.abs(lo) || 1)
    const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw))
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw)
    const from = Math.floor(lo / step + 1e-9) * step, to = Math.ceil(hi / step - 1e-9) * step
    const ticks = []
    for (let v = from; v <= to + step / 2; v += step) ticks.push(+v.toFixed(10))
    return { from, to, ticks }
  }
  function readTable(table) {
    const rows = [...table.rows].map((r) => [...r.cells].map((c) => c.textContent.trim()))
    if (rows.length < 2 || rows[0].length < 2) return null
    const [head, ...body] = rows
    const series = head.slice(1).map((name, i) => ({ name, values: body.map((r) => num(r[i + 1] ?? '')) }))
    if (series.some((s) => s.values.every((v) => v == null))) return null
    return { cats: body.map((r) => r[0]), series, unit: unitOf(body[0][1] ?? '') }
  }
  function chartSvg(kind, w, h, label) {
    const svg = document.createElementNS(SVG, 'svg')
    for (const [k, v] of [['class', 'chart ' + kind], ['width', w], ['height', h], ['viewBox', '0 0 ' + w + ' ' + h], ['role', 'img'], ['aria-label', label]]) svg.setAttribute(k, v)
    return svg
  }
  /** The chart in place of its table, with a legend (names beside their colour) when there is more than one colour. */
  function putChart(table, svg, legend) {
    const fig = document.createElement('figure')
    fig.className = 'chart'
    // As wide as the drawing: a long legend wraps under it rather than widening the card past it.
    fig.style.maxWidth = svg.getAttribute('width') + 'px'
    fig.append(svg)
    if (legend) {
      const div = document.createElement('div')
      div.className = 'legend'
      legend.forEach((name, i) => { const s = document.createElement('span'); s.className = 's' + (i + 1); s.textContent = name; div.append(s) })
      fig.append(div)
    }
    if (table.caption) { const c = document.createElement('figcaption'); c.textContent = table.caption.textContent; fig.append(c) }
    table.replaceWith(fig)
  }
  /** The value axis: hairlines at round values, the one at zero (or the bottom) a little darker. */
  function valueAxis(svg, sc, u, left, right, Y) {
    for (const t of sc.ticks) {
      make('line', { class: t === 0 || (sc.from > 0 && t === sc.from) ? 'base' : 'grid', x1: left, x2: right, y1: Y(t), y2: Y(t) }, svg)
      make('text', { x: left - 8, y: Y(t), 'text-anchor': 'end', 'dominant-baseline': 'central' }, svg, fmt(t, u))
    }
  }
  const tip = (el, text) => make('title', {}, el, text)

  function drawLine(table, d) {
    const W = 360, H = 176, top = 8, bottom = 24, n = d.cats.length
    const all = d.series.flatMap((s) => s.values).filter((v) => v != null)
    let lo = Math.min(...all)
    const hi = Math.max(...all)
    if (lo >= 0 && lo < hi * 0.5) lo = 0
    const sc = niceScale(lo, hi)
    const left = Math.max(...sc.ticks.map((t) => wide(fmt(t, d.unit)))) + 12
    const ends = d.series.map((s) => { const i = s.values.findLastIndex((v) => v != null); return { i, text: fmt(s.values[i], d.unit) } })
    const right = W - Math.max(...ends.map((e) => wide(e.text))) - 14
    const X = (i) => (n === 1 ? (left + right) / 2 : left + 6 + (i * (right - left - 12)) / (n - 1)), Y = (v) => top + (H - top - bottom) * (1 - (v - sc.from) / (sc.to - sc.from))
    const svg = chartSvg('line', W, H, d.series.map((s) => s.name).join(', '))
    valueAxis(svg, sc, d.unit, left, right, Y)
    // Names along the bottom, as many as fit side by side; the last always, so one too close before it is left out.
    const every = Math.max(1, Math.ceil((Math.max(...d.cats.map(wide)) + 10) / ((right - left) / Math.max(1, n - 1))))
    d.cats.forEach((c, i) => { if (i === n - 1 || (i % every === 0 && n - 1 - i >= every)) make('text', { x: X(i), y: H - 6, 'text-anchor': 'middle' }, svg, c) })
    d.series.forEach((s, k) => {
      const pts = s.values.map((v, i) => (v == null ? null : [X(i), Y(v)]))
      let path = '', pen = false
      for (const p of pts) { if (!p) { pen = false; continue } path += (pen ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); pen = true }
      // One series alone gets a faint wash under its line.
      if (d.series.length === 1 && pts.every(Boolean)) make('path', { class: 'wash s1', d: path + 'L' + X(n - 1) + ' ' + Y(Math.max(sc.from, Math.min(0, sc.to))) + 'L' + X(0) + ' ' + Y(Math.max(sc.from, Math.min(0, sc.to))) + 'Z' }, svg)
      make('path', { class: 'series s' + (k + 1), d: path }, svg)
    })
    // The last value of each line at its end, unless two would sit on each other (then the legend and the hover say it).
    const endY = ends.map((e, k) => Y(d.series[k].values[e.i]))
    const apart = endY.every((y, i) => endY.every((z, j) => i === j || Math.abs(y - z) >= 14))
    ends.forEach((e, k) => {
      make('circle', { class: 'end s' + (k + 1), cx: X(e.i), cy: endY[k], r: 4 }, svg)
      if (apart) make('text', { class: 'value', x: X(e.i) + 9, y: endY[k], 'dominant-baseline': 'central' }, svg, e.text)
    })
    // Hovering a column of the chart tells every value at that point.
    const slot = n === 1 ? right - left : (right - left - 12) / (n - 1)
    d.cats.forEach((c, i) => tip(make('rect', { class: 'hit', x: X(i) - slot / 2, y: top, width: slot, height: H - top - bottom }, svg), [c, ...d.series.map((s) => s.name + ': ' + (s.values[i] == null ? '–' : fmt(s.values[i], d.unit)))].join('\\n')))
    putChart(table, svg, d.series.length > 1 && d.series.map((s) => s.name))
  }

  function drawColumns(table, d) {
    const n = d.cats.length, m = d.series.length, H = 190, top = 14, bottom = 24
    const all = d.series.flatMap((s) => s.values).filter((v) => v != null)
    const sc = niceScale(Math.min(0, ...all), Math.max(0, ...all))
    const left = Math.max(...sc.ticks.map((t) => wide(fmt(t, d.unit)))) + 12
    // Columns at most 24px, 2px apart within a group; a group as wide as its name needs.
    const bar = Math.max(8, Math.min(24, (300 / n - 14 - 2 * (m - 1)) / m)), group = m * bar + (m - 1) * 2
    const band = Math.max(group + 16, Math.min(96, Math.max(...d.cats.map(wide)) + 12))
    const W = left + n * band + 4
    const Y = (v) => top + (H - top - bottom) * (1 - (v - sc.from) / (sc.to - sc.from)), zero = Y(0)
    const svg = chartSvg('column', W, H, d.series.map((s) => s.name).join(', '))
    valueAxis(svg, sc, d.unit, left, W, Y)
    d.cats.forEach((c, i) => {
      const x0 = left + i * band + (band - group) / 2
      make('text', { x: left + i * band + band / 2, y: H - 6, 'text-anchor': 'middle' }, svg, c)
      d.series.forEach((s, k) => {
        const v = s.values[i]
        if (v == null) return
        const x = x0 + k * (bar + 2), y = Y(v), r = Math.min(4, Math.abs(zero - y), bar / 2), up = y <= zero
        // Rounded at the value's end, square at zero.
        const path = up
          ? 'M' + x + ' ' + zero + 'V' + (y + r) + 'A' + r + ' ' + r + ' 0 0 1 ' + (x + r) + ' ' + y + 'H' + (x + bar - r) + 'A' + r + ' ' + r + ' 0 0 1 ' + (x + bar) + ' ' + (y + r) + 'V' + zero + 'Z'
          : 'M' + x + ' ' + zero + 'V' + (y - r) + 'A' + r + ' ' + r + ' 0 0 0 ' + (x + r) + ' ' + y + 'H' + (x + bar - r) + 'A' + r + ' ' + r + ' 0 0 0 ' + (x + bar) + ' ' + (y - r) + 'V' + zero + 'Z'
        make('path', { class: 'bar s' + (k + 1), d: path }, svg)
        // One series: its value on each column's cap (several: the legend and the hover say them).
        if (m === 1) make('text', { class: 'value', x: x + bar / 2, y: up ? y - 5 : y + 13, 'text-anchor': 'middle' }, svg, fmt(v, d.unit))
        tip(make('rect', { class: 'hit', x: x - 1, y: top, width: bar + 2, height: H - top - bottom }, svg), c + ' · ' + s.name + ': ' + fmt(v, d.unit))
      })
    })
    putChart(table, svg, m > 1 && d.series.map((s) => s.name))
  }

  function drawShare(table, d) {
    const parts = d.cats.map((name, i) => ({ name, v: d.series[0].values[i] })).filter((p) => p.v > 0)
    if (!parts.length || parts.length > 6) return
    const total = parts.reduce((a, p) => a + p.v, 0), W = 360, H = 28, avail = W - 2 * (parts.length - 1)
    const svg = chartSvg('share', W, H, d.series[0].name)
    let x = 0
    const names = parts.map((p, i) => {
      const w = (p.v / total) * avail, pct = p.v / total < 0.01 ? '<1%' : Math.round((p.v / total) * 100) + '%'
      tip(make('rect', { class: 'bar s' + (i + 1), x, y: 0, width: Math.max(1, w), height: H, rx: Math.min(4, w / 2) }, svg), p.name + ': ' + fmt(p.v, d.unit) + ' (' + pct + ')')
      // Its share inside the part when it fits; otherwise beside its name in the legend.
      const fits = wide(pct) + 14 <= w
      if (fits) make('text', { class: 'in s' + (i + 1), x: x + 7, y: H / 2, 'dominant-baseline': 'central' }, svg, pct)
      x += w + 2
      return fits ? p.name : p.name + ' ' + pct
    })
    putChart(table, svg, names)
  }

  /** One whole as a ring of slices, from the top clockwise in the order given; names, shares and amounts beside it. */
  function drawPie(table, d) {
    const parts = d.cats.map((name, i) => ({ name, v: d.series[0].values[i] })).filter((p) => p.v > 0)
    if (!parts.length || parts.length > 6) return
    const total = parts.reduce((a, p) => a + p.v, 0), R = 66, r = 30, cx = R + 2, cy = R + 2, H = 2 * R + 4
    const rows = parts.map((p) => ({ ...p, pct: p.v / total < 0.01 ? '<1%' : Math.round((p.v / total) * 100) + '%', amount: fmt(p.v, d.unit) }))
    const nameW = Math.max(...rows.map((p) => wide(p.name))), pctW = Math.max(...rows.map((p) => wide(p.pct))), amountW = Math.max(...rows.map((p) => wide(p.amount)))
    const keyX = H + 18, W = Math.ceil(keyX + 16 + nameW + 14 + pctW + 12 + amountW + 8)
    const svg = chartSvg('pie', W, H, d.series[0].name)
    const at = (radius, a) => (cx + radius * Math.cos(a)).toFixed(2) + ' ' + (cy + radius * Math.sin(a)).toFixed(2)
    let a = -Math.PI / 2
    rows.forEach((p, i) => {
      const sweep = (p.v / total) * 2 * Math.PI, b = a + sweep, big = sweep > Math.PI ? 1 : 0
      // A part that is the whole is a full ring (an arc cannot end where it starts).
      const path = rows.length === 1
        ? 'M' + at(R, 0) + 'A' + R + ' ' + R + ' 0 1 1 ' + at(R, Math.PI) + 'A' + R + ' ' + R + ' 0 1 1 ' + at(R, 0) + 'ZM' + at(r, 0) + 'A' + r + ' ' + r + ' 0 1 0 ' + at(r, Math.PI) + 'A' + r + ' ' + r + ' 0 1 0 ' + at(r, 0) + 'Z'
        : 'M' + at(R, a) + 'A' + R + ' ' + R + ' 0 ' + big + ' 1 ' + at(R, b) + 'L' + at(r, b) + 'A' + r + ' ' + r + ' 0 ' + big + ' 0 ' + at(r, a) + 'Z'
      tip(make('path', { class: 'slice s' + (i + 1), d: path, 'fill-rule': 'evenodd' }, svg), p.name + ': ' + p.amount + ' (' + p.pct + ')')
      // Its share on the slice where the slice is wide enough to hold it.
      const mid = a + sweep / 2, where = (R + r) / 2
      if (sweep * where >= wide(p.pct) + 6 && R - r >= wide(p.pct) + 6) make('text', { class: 'in s' + (i + 1), x: cx + where * Math.cos(mid), y: cy + where * Math.sin(mid), 'text-anchor': 'middle', 'dominant-baseline': 'central' }, svg, p.pct)
      a = b
    })
    make('text', { class: 'total', x: cx, y: cy - 5, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, svg, fmt(total, d.unit))
    make('text', { x: cx, y: cy + 13, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, svg, d.series[0].name)
    // Beside the ring: each part's colour, name, share and amount, in the ring's order.
    const top = cy - (rows.length * 22) / 2 + 11
    rows.forEach((p, i) => {
      const y = top + i * 22
      make('rect', { class: 'key s' + (i + 1), x: keyX, y: y - 5, width: 10, height: 10, rx: 3 }, svg)
      make('text', { class: 'name', x: keyX + 16, y, 'dominant-baseline': 'central' }, svg, p.name)
      make('text', { class: 'value', x: keyX + 16 + nameW + 14 + pctW, y, 'text-anchor': 'end', 'dominant-baseline': 'central' }, svg, p.pct)
      make('text', { x: W - 8, y, 'text-anchor': 'end', 'dominant-baseline': 'central' }, svg, p.amount)
    })
    putChart(table, svg, false)
  }

  function drawChart(table) {
    const d = readTable(table)
    if (!d) return
    if (table.classList.contains('share')) return drawShare(table, d)
    if (table.classList.contains('pie')) return drawPie(table, d)
    // Past four series the colours stop being told apart: the table stays a table.
    if (d.series.length > 4) return
    if (table.classList.contains('column')) drawColumns(table, d)
    else drawLine(table, d)
  }

  /** span.spark data-values="3 5 4 8": a small line of the trend, its latest value marked. */
  function drawSpark(el) {
    const vals = (el.dataset.values || '').trim().split(/ +/).map(num).filter((v) => v != null)
    if (vals.length < 2) return
    const W = 84, H = 22, lo = Math.min(...vals), hi = Math.max(...vals)
    const X = (i) => 2 + (i * (W - 4)) / (vals.length - 1), Y = (v) => H - 3 - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * (H - 6)
    const svg = document.createElementNS(SVG, 'svg')
    for (const [k, v] of [['width', W], ['height', H], ['viewBox', '0 0 ' + W + ' ' + H]]) svg.setAttribute(k, v)
    make('polyline', { points: vals.map((v, i) => X(i).toFixed(1) + ',' + Y(v).toFixed(1)).join(' ') }, svg)
    make('circle', { cx: X(vals.length - 1), cy: Y(vals.at(-1)), r: 3 }, svg)
    tip(svg, vals.join(' → '))
    el.replaceChildren(svg)
  }

  /** table.heat: each number shaded by how big it is among the others in the table. */
  function shadeHeat(table) {
    const cells = [...table.querySelectorAll('td')].filter((td) => td.cellIndex > 0).map((td) => ({ td, v: num(td.textContent) })).filter((c) => c.v != null)
    if (!cells.length) return
    const lo = Math.min(...cells.map((c) => c.v)), hi = Math.max(...cells.map((c) => c.v))
    for (const c of cells) {
      const p = Math.round(8 + (hi === lo ? 1 : (c.v - lo) / (hi - lo)) * 77)
      c.td.style.setProperty('--p', p)
      if (p > 55) c.td.classList.add('hot')
    }
  }

  /** ol.gantt data-scale="Apr|May|Jun": a row a task (li data-span="1-2", or by name), across the periods. */
  function drawGantt(list) {
    const scale = (list.dataset.scale || '').split('|').map((s) => s.trim()).filter(Boolean), n = scale.length
    if (!n) return
    const at = (t) => { const k = scale.indexOf(t.trim()); if (k >= 0) return k; const v = parseInt(t, 10); return v >= 1 && v <= n ? v - 1 : null }
    const grid = document.createElement('div')
    grid.className = 'gantt'
    grid.style.setProperty('--n', n)
    const row = (label) => {
      const r = document.createElement('div'), name = document.createElement('span')
      name.textContent = label
      name.style.gridColumn = 1
      r.append(name)
      for (let i = 0; i < n; i++) { const s = document.createElement('s'); s.style.gridColumn = i + 2; r.append(s) }
      grid.append(r)
      return r
    }
    const head = row('')
    head.className = 'scale'
    scale.forEach((s, i) => { head.children[i + 1].textContent = s })
    for (const li of list.children) {
      const name = li.textContent.trim(), r = row(name)
      const [a, b = a] = (li.dataset.span || '').split(/[-–]/).map(at)
      if (a == null || b == null) continue
      const bar = document.createElement('i')
      bar.className = li.className
      bar.style.gridColumn = Math.min(a, b) + 2 + ' / ' + (Math.max(a, b) + 3)
      bar.title = name + ': ' + scale[Math.min(a, b)] + (a === b ? '' : '–' + scale[Math.max(a, b)])
      r.append(bar)
    }
    list.replaceWith(grid)
  }

  // ── cards ──
  const cards = new Map()
  for (const c of data.cards) {
    const el = document.createElement('section')
    el.className = 'card'
    el.dataset.id = c.id
    if (c.w) { el.style.width = c.w + 'px'; el.style.maxWidth = 'none' }
    el.dataset.color = c.color || 'white'
    if (c.title) { const h = document.createElement('h2'); h.textContent = c.title; el.append(h) }
    const body = document.createElement('div')
    body.className = 'body'
    if (c.html) body.innerHTML = c.html
    else { body.classList.add('text'); body.textContent = c.text || '' }
    for (const list of body.querySelectorAll('ol.seq')) drawSequence(list)
    for (const list of body.querySelectorAll('ol.gantt')) drawGantt(list)
    for (const table of body.querySelectorAll('table.chart')) drawChart(table)
    for (const table of body.querySelectorAll('table.heat')) shadeHeat(table)
    for (const el of body.querySelectorAll('.spark')) drawSpark(el)
    // A diff: lines that start with + or - are marked as added or removed.
    for (const pre of body.querySelectorAll('pre.diff')) {
      const lines = pre.textContent.split('\\n')
      pre.textContent = ''
      for (const line of lines) {
        const span = document.createElement('span')
        span.textContent = line || ' '
        if (line[0] === '+') span.className = 'add'
        else if (line[0] === '-') span.className = 'del'
        pre.append(span)
      }
    }
    // A cell of a few characters is a value, not prose: it stays on one line. (Measured by how wide it is drawn, not
    // by characters: twelve Japanese ones are a phrase as wide as a sentence, which must be free to wrap.)
    for (const td of body.querySelectorAll('td')) if (!td.children.length && wide(td.textContent.trim()) <= 90) td.classList.add('short')
    el.append(body)
    world.append(el)
    cards.set(c.id, { card: c, el, x: 0, y: 0 })
  }
  // ── layout ──
  // Room between cards: enough for an arrow and its label.
  const GAP = 72, LINK_GAP = 136
  const fits = (width, height) => Math.min(1, (innerWidth - 40) / width, (innerHeight - 90) / height)
  /** Cards with no arrows among them: in columns, each to the shortest so far, in order. */
  function columns(free, n) {
    const tops = Array(n).fill(0), widths = Array(n).fill(0), at = []
    for (const v of free) {
      const i = tops.indexOf(Math.min(...tops))
      at.push({ v, i, y: tops[i] })
      tops[i] += v.el.offsetHeight + GAP
      widths[i] = Math.max(widths[i], v.el.offsetWidth)
    }
    const lefts = widths.reduce((xs, w, i) => [...xs, i ? xs[i - 1] + widths[i - 1] + GAP : 0], [])
    return { width: lefts[n - 1] + widths[n - 1], height: Math.max(...tops) - GAP, at: at.map(({ v, i, y }) => ({ v, x: lefts[i], y })) }
  }
  /**
   * Linked cards go in ranks along their arrows (a card comes after everything that points to it);
   * cards nobody links to or from make a last rank. Null when no arrows join these cards.
   */
  function ranksOf(free) {
    const ids = new Set(free.map((v) => v.card.id))
    const links = (data.links || []).filter((l) => ids.has(l.from) && ids.has(l.to) && l.from !== l.to)
    if (!links.length) return null
    const rank = new Map(free.map((v) => [v.card.id, 0]))
    for (let i = 0; i < free.length; i++) {
      let moved = false
      for (const l of links) {
        const r = rank.get(l.from) + 1
        // (the bound keeps a loop of arrows from pushing cards on for ever)
        if (rank.get(l.to) < r && r < free.length) { rank.set(l.to, r); moved = true }
      }
      if (!moved) break
    }
    const linked = new Set(links.flatMap((l) => [l.from, l.to]))
    const groups = []
    for (const v of free) if (linked.has(v.card.id)) (groups[rank.get(v.card.id)] ||= []).push(v)
    const loose = free.filter((v) => !linked.has(v.card.id))
    return [...groups.filter(Boolean), ...(loose.length ? [loose] : [])]
  }
  /** Ranks side by side: arrows run left to right. Each rank is a column, centred on the tallest. */
  function rankedAcross(groups) {
    const spans = groups.map((g) => g.reduce((n, v) => n + v.el.offsetHeight, 0) + GAP * (g.length - 1))
    const tallest = Math.max(...spans)
    const at = []
    let x = 0
    groups.forEach((g, i) => {
      let y = (tallest - spans[i]) / 2
      for (const v of g) { at.push({ v, x, y }); y += v.el.offsetHeight + GAP }
      x += Math.max(...g.map((v) => v.el.offsetWidth)) + LINK_GAP
    })
    return { width: x - LINK_GAP, height: tallest, at }
  }
  /**
   * Rows that keep cards next to what they are linked to: once a row is placed, the cards its arrows lead
   * to come in the row right under it (in the order of the cards they come from), before the rest of the
   * cards beside it. So most arrows reach only to the next row. A row with more cards than fit in maxWidth
   * wraps, and the board grows downwards; every row is centred.
   */
  function clustered(free, maxWidth) {
    const byId = new Map(free.map((v) => [v.card.id, v]))
    const links = (data.links || []).filter((l) => byId.has(l.from) && byId.has(l.to) && l.from !== l.to)
    const parents = new Map(free.map((v) => [v, []]))
    for (const l of links) parents.get(byId.get(l.to)).push(byId.get(l.from))
    // A card no arrow touches belongs with the card before it in the list: it is placed as if that card led to it
    // (no arrow is drawn), so nearness says what an arrow would have.
    const linked = new Set(links.flatMap((l) => [byId.get(l.from), byId.get(l.to)]))
    free.forEach((v, i) => { if (i && !linked.has(v)) parents.get(v).push(free[i - 1]) })
    const placed = new Map(), queued = new Set(), rows = []
    const emit = (list, loose) => {
      const split = []
      let row = [], w = 0
      for (const v of list) {
        if (row.length && w + GAP + v.el.offsetWidth > maxWidth) { split.push(row); row = []; w = 0 }
        w += (row.length ? GAP : 0) + v.el.offsetWidth
        row.push(v)
      }
      if (row.length) split.push(row)
      for (const r of split) {
        r.forEach((v, i) => placed.set(v, i))
        rows.push({ row: r, loose })
        // What this row's arrows lead to, once everything else that leads there is placed too.
        const next = free.filter((v) => !placed.has(v) && !queued.has(v) && parents.get(v).length && parents.get(v).every((p) => placed.has(p)) && parents.get(v).some((p) => r.includes(p)))
        const from = (v) => { const here = parents.get(v).filter((p) => r.includes(p)); return here.reduce((n, p) => n + placed.get(p), 0) / here.length }
        next.sort((x, y) => from(x) - from(y))
        for (const v of next) queued.add(v)
        if (next.length) emit(next, false)
      }
    }
    emit(free.filter((v) => !parents.get(v).length), false)
    // (cards in a loop of arrows have no first one: each is started in turn)
    for (let rest; (rest = free.filter((v) => !placed.has(v))).length; ) emit([rest[0]], false)
    const widths = rows.map((r) => r.row.reduce((n, v) => n + v.el.offsetWidth, 0) + GAP * (r.row.length - 1))
    const width = Math.max(...widths)
    const at = []
    let y = 0
    rows.forEach((r, i) => {
      let x = (width - widths[i]) / 2
      for (const v of r.row) { at.push({ v, x, y }); x += v.el.offsetWidth + GAP }
      // Room for arrows and their labels between rows.
      y += Math.max(...r.row.map((v) => v.el.offsetHeight)) + LINK_GAP
    })
    return { width, height: y - LINK_GAP, at }
  }
  // ── layouts an agent can name (data.layout), each for a kind of content ──
  // Each says where every card goes, and its marks: what it draws besides the cards (a group's column and heading,
  // a lane, the time axis). ties (from a date on the axis to its card) and branches (a mind map's) are lines drawn
  // with the arrows, so they follow a card the user drags.
  const marks = $('marks'), tieLayer = $('ties')
  let ties = [], branches = [], markBox = null
  const STACK = 20, PAD = 16
  /** Cards by their group, in the order the groups are first named ('' for cards in none). */
  function byGroup(list) {
    const m = new Map()
    for (const v of list) {
      const g = (v.card.group || '').trim()
      if (!m.has(g)) m.set(g, [])
      m.get(g).push(v)
    }
    return m
  }
  /** A card as wide (and as tall) as the cards it lines up with; unstretch gives it its own size again. */
  const stretch = (v, w, h) => {
    if (w && !v.card.w) v.el.style.width = w + 'px'
    if (h) v.el.style.minHeight = h + 'px'
  }
  const unstretch = (v) => { v.el.style.width = v.card.w ? v.card.w + 'px' : ''; v.el.style.minHeight = '' }
  /** Cards side by side, a new row whenever the next would run past maxWidth. */
  function inRows(list, maxWidth, gap) {
    const rows = []
    let row = null
    for (const v of list) {
      const w = v.el.offsetWidth
      if (!row || row.w + gap + w > maxWidth) rows.push((row = { list: [], w: -gap, h: 0 }))
      row.list.push(v)
      row.w += gap + w
      row.h = Math.max(row.h, v.el.offsetHeight)
    }
    return rows
  }

  /**
   * doc: one column read top to bottom, every card as wide as the widest (within a comfortable line), but never
   * wider than the pane: a note is read at full size, and a diagram wider than that is drawn smaller in its card.
   */
  function docLayout(all) {
    const room = innerWidth - 80
    const w = Math.max(360, Math.min(room, Math.min(680, Math.max(560, ...all.map((v) => v.el.offsetWidth)))))
    for (const v of all) stretch(v, w)
    // (arrows between them need room for their labels)
    const gap = (data.links || []).length ? GAP : 28
    const at = []
    let y = 0
    for (const v of all) { at.push({ v, x: (w - v.el.offsetWidth) / 2, y }); y += v.el.offsetHeight + gap }
    return { at, marks: [] }
  }

  /** groups: under a heading for each group, a column of its cards. Cards in no group lead, in a row above. */
  function groupsLayout(all, maxWidth) {
    const HEAD = 44, COL = 28, BAND = 36
    const groups = byGroup(all), lead = groups.get('') || []
    groups.delete('')
    const cols = [...groups].map(([name, list]) => {
      const w = Math.max(240, ...list.map((v) => v.el.offsetWidth))
      for (const v of list) stretch(v, w)
      return { name, list, w, h: HEAD + list.reduce((n, v) => n + v.el.offsetHeight, 0) + STACK * (list.length - 1) + PAD }
    })
    // Columns run on into another band below when they would be wider than the pane holds at a readable size.
    const bands = []
    let band = null
    for (const c of cols) {
      const cw = c.w + PAD * 2
      if (!band || band.w + COL + cw > maxWidth) bands.push((band = { cols: [], w: -COL }))
      band.cols.push(c)
      band.w += COL + cw
    }
    const leadRows = inRows(lead, maxWidth, GAP)
    const width = Math.max(...bands.map((b) => b.w), ...leadRows.map((r) => r.w))
    const at = [], marks = []
    let y = 0
    for (const r of leadRows) {
      let x = (width - r.w) / 2
      for (const v of r.list) { at.push({ v, x, y: y + (r.h - v.el.offsetHeight) / 2 }); x += v.el.offsetWidth + GAP }
      y += r.h + BAND
    }
    for (const b of bands) {
      let x = (width - b.w) / 2
      const h = Math.max(...b.cols.map((c) => c.h))
      for (const c of b.cols) {
        marks.push({ kind: 'panel', x, y, w: c.w + PAD * 2, h }, { kind: 'head', x: x + PAD + 2, y: y + 12, w: c.w - 4, text: c.name })
        let cy = y + HEAD
        for (const v of c.list) { at.push({ v, x: x + PAD + (c.w - v.el.offsetWidth) / 2, y: cy }); cy += v.el.offsetHeight + STACK }
        x += c.w + PAD * 2 + COL
      }
      y += h + BAND
    }
    return { at, marks }
  }

  /**
   * lanes: a lane for each group; along the lanes, a step for each card in the order the arrows go. The lanes run
   * across, one under another, when that fits the pane at a readable size; else side by side, the steps going down.
   */
  function lanesLayout(all, maxWidth) {
    const LABEL = 136, LANE_GAP = 12, LANE_PAD = 18, ACROSS = 104, DOWN = 56, HEAD = 46
    const ids = new Map(all.map((v) => [v.card.id, v]))
    const links = (data.links || []).filter((l) => ids.has(l.from) && ids.has(l.to) && l.from !== l.to)
    const lanes = [...byGroup(all)]
    // A card comes after everything that leads to it, and after the card before it in its lane.
    const step = new Map(all.map((v) => [v, 0]))
    const after = (v, s) => { if (step.get(v) < s && s < all.length) { step.set(v, s); return true } return false }
    for (let round = 0; round < all.length; round++) {
      let changed = false
      for (const l of links) changed = after(ids.get(l.to), step.get(ids.get(l.from)) + 1) || changed
      for (const [, list] of lanes) list.forEach((v, i) => { if (i) changed = after(v, step.get(list[i - 1]) + 1) || changed })
      if (!changed) break
    }
    const used = [...new Set(step.values())].sort((a, b) => a - b), col = new Map(used.map((s, i) => [s, i]))
    const atStep = used.map((s) => all.filter((v) => step.get(v) === s))
    // (two cards of a lane at one step, which only a loop of arrows makes, go one after the other)
    const cellsOf = (list) => { const m = new Map(); for (const v of list) { const i = col.get(step.get(v)); if (!m.has(i)) m.set(i, []); m.get(i).push(v) } return m }
    const sum = (list, f, gap) => list.reduce((n, v) => n + f(v), 0) + gap * (list.length - 1)
    const at = [], marks = []
    const colW = atStep.map((list) => Math.max(...list.map((v) => v.el.offsetWidth)))
    const acrossW = LABEL + sum(colW, (w) => w, ACROSS) + LANE_PAD
    if (acrossW <= maxWidth) {
      const lefts = colW.map((_, i) => LABEL + colW.slice(0, i).reduce((n, w) => n + w + ACROSS, 0))
      let y = 0
      for (const [name, list] of lanes) {
        const cells = cellsOf(list)
        const h = Math.max(...[...cells.values()].map((c) => sum(c, (v) => v.el.offsetHeight, STACK))) + LANE_PAD * 2
        marks.push({ kind: 'lane', x: 0, y, w: acrossW, h, text: name })
        for (const [i, c] of cells) {
          let cy = y + (h - sum(c, (v) => v.el.offsetHeight, STACK)) / 2
          for (const v of c) { at.push({ v, x: lefts[i] + (colW[i] - v.el.offsetWidth) / 2, y: cy }); cy += v.el.offsetHeight + STACK }
        }
        y += h + LANE_GAP
      }
      return { at, marks }
    }
    // Side by side, the lanes are kept narrow (a lane is as wide as its widest card, with little round it), so that
    // three or four of them still fit a narrow pane.
    const SIDE = 10
    const laneW = lanes.map(([, list]) => Math.max(...list.map((v) => v.el.offsetWidth)))
    const rowH = atStep.map((list) => Math.max(...[...cellsOf(list).values()].map((c) => sum(c, (v) => v.el.offsetHeight, STACK))))
    const height = HEAD + sum(rowH, (h) => h, DOWN) + SIDE * 2
    const tops = rowH.map((_, i) => HEAD + rowH.slice(0, i).reduce((n, h) => n + h + DOWN, 0))
    let x = 0
    lanes.forEach(([name, list], k) => {
      const w = laneW[k] + SIDE * 2
      marks.push({ kind: 'lane down', x, y: 0, w, h: height, text: name })
      for (const [i, c] of cellsOf(list)) {
        let cy = tops[i]
        for (const v of c) { at.push({ v, x: x + (w - v.el.offsetWidth) / 2, y: cy }); cy += v.el.offsetHeight + STACK }
      }
      x += w + LANE_GAP
    })
    return { at, marks }
  }

  /** grid: tiles of one size in even rows, a section under a heading for each group. */
  function gridLayout(all, maxWidth) {
    const TILE = 24
    // As many to a row as fit at a readable tile width (up to four); the tiles as wide as the widest card needs, within that.
    const n = Math.max(1, Math.min(4, all.length, Math.floor((maxWidth + TILE) / (240 + TILE))))
    const w = Math.max(200, Math.min(...[420, Math.floor((maxWidth - TILE * (n - 1)) / n)], Math.max(...all.map((v) => v.el.offsetWidth))))
    for (const v of all) stretch(v, w)
    // As many to a row as fit, spread so the last row is not left with one.
    const sections = [...byGroup(all)].map(([name, list]) => ({ name, list, k: Math.min(n, Math.ceil(list.length / Math.ceil(list.length / n))) }))
    const width = Math.max(...sections.map((s) => s.k * (w + TILE) - TILE))
    const at = [], marks = []
    let y = 0
    for (const s of sections) {
      if (s.name) { marks.push({ kind: 'head section', x: 0, y, w: width, text: s.name }); y += 38 }
      for (let i = 0; i < s.list.length; i += s.k) {
        const row = s.list.slice(i, i + s.k), h = Math.max(...row.map((v) => v.el.offsetHeight))
        row.forEach((v, j) => { stretch(v, 0, h); at.push({ v, x: j * (w + TILE), y }) })
        y += h + TILE
      }
      y += 22
    }
    return { at, marks }
  }

  /**
   * mindmap: the first card in the middle; every other card hangs from the card a link to it comes from (else
   * from the middle). The branches split between the right (read first, top down) and the left, by the room they take.
   */
  function mindmapLayout(all, maxWidth) {
    const HG = 64, VG = 18
    const root = all[0], ids = new Map(all.map((v) => [v.card.id, v]))
    root.el.classList.add('root')
    const parent = new Map()
    const under = (v, p) => { for (let q = p; q; q = parent.get(q)) if (q === v) return true; return false }
    for (const l of data.links || []) {
      const p = ids.get(l.from), c = ids.get(l.to)
      // (the first link to a card decides where it hangs; one that would make a loop is left out)
      if (p && c && c !== root && !parent.has(c) && !under(c, p)) parent.set(c, p)
    }
    for (const v of all) if (v !== root && !parent.has(v)) parent.set(v, root)
    const kids = new Map(all.map((v) => [v, []]))
    for (const v of all) if (v !== root) kids.get(parent.get(v)).push(v)
    const block = new Map()
    const span = (list) => list.reduce((n, c) => n + sizeOf(c), 0) + VG * Math.max(0, list.length - 1)
    function sizeOf(v) {
      if (!block.has(v)) block.set(v, Math.max(v.el.offsetHeight, span(kids.get(v))))
      return block.get(v)
    }
    const first = kids.get(root), total = span(first), right = [], left = []
    let sum = 0
    for (const c of first) { (!right.length || sum + sizeOf(c) / 2 <= total / 2 ? right : left).push(c); sum += sizeOf(c) + VG }
    function side(list) {
      const depth = new Map(), colW = []
      const walk = (v, d) => { depth.set(v, d); colW[d] = Math.max(colW[d] || 0, v.el.offsetWidth); for (const c of kids.get(v)) walk(c, d + 1) }
      for (const c of list) walk(c, 1)
      // How far each depth's column starts from the middle card's side.
      const off = [0, HG]
      for (let d = 2; d < colW.length; d++) off[d] = off[d - 1] + colW[d - 1] + HG
      const out = []
      const put = (v, top) => {
        out.push({ v, d: depth.get(v), y: top + (sizeOf(v) - v.el.offsetHeight) / 2 })
        let y = top + (sizeOf(v) - span(kids.get(v))) / 2
        for (const c of kids.get(v)) { put(c, y); y += sizeOf(c) + VG }
      }
      let y = 0
      for (const c of list) { put(c, y); y += sizeOf(c) + VG }
      const reach = colW.length > 1 ? off[colW.length - 1] + colW[colW.length - 1] : 0
      return { out, off, height: span(list), reach }
    }
    // Both sides of the middle when that fits the pane at a readable size; else all to the right;
    // else an outline, each card under the one it hangs from and further in.
    let R = side(right), L = side(left), elbow = false
    const at = []
    if (L.reach + root.el.offsetWidth + R.reach > maxWidth) { R = side(first); L = side([]) }
    if (L.reach + root.el.offsetWidth + R.reach <= maxWidth) {
      const H = Math.max(R.height, L.height, root.el.offsetHeight), mid = L.reach
      at.push({ v: root, x: mid, y: (H - root.el.offsetHeight) / 2 })
      for (const o of R.out) at.push({ v: o.v, x: mid + root.el.offsetWidth + R.off[o.d], y: (H - R.height) / 2 + o.y })
      for (const o of L.out) at.push({ v: o.v, x: mid - L.off[o.d] - o.v.el.offsetWidth, y: (H - L.height) / 2 + o.y })
    } else {
      elbow = true
      let y = 0
      const put = (v, d) => {
        if (d === 1 && at.length > 1) y += 12
        at.push({ v, x: d * 44, y })
        y += v.el.offsetHeight + 14
        for (const c of kids.get(v)) put(c, d + 1)
      }
      put(root, 0)
    }
    // A branch takes the hue of the card it starts from next to the middle: its colour if it has one, else the next series hue.
    const hue = new Map()
    first.forEach((c, i) => hue.set(c, c.card.color && c.card.color !== 'white' ? getComputedStyle(c.el).getPropertyValue('--hue') : 'var(--s' + ((i % 6) + 1) + ')'))
    const topOf = (v) => { while (parent.get(v) !== root) v = parent.get(v); return v }
    const branches = all.filter((v) => v !== root).map((v) => ({ from: parent.get(v), to: v, c: hue.get(topOf(v)), deep: parent.get(v) !== root, elbow }))
    return { at, marks: [], branches }
  }

  /**
   * timeline: cards along a time axis in the order given, each with its when on the axis: across the board,
   * above and below in turn; down the side instead when that would run wider than the pane holds.
   */
  function timelineLayout(all, maxWidth) {
    const RISE = 44
    const whenW = (v) => (v.card.when ? wide(v.card.when) + 22 : 14)
    const at = [], marks = [], ties = []
    const dots = [], right = [-Infinity, -Infinity]
    let last = null
    all.forEach((v, i) => {
      const w = v.el.offsetWidth, s = i % 2
      const c = Math.max(w / 2, right[s] + 28 + w / 2, last ? last.c + Math.max(72, (whenW(last.v) + whenW(v)) / 2 + 12) : 0)
      dots.push(c)
      right[s] = c + w / 2
      last = { c, v }
    })
    const width = Math.max(...all.map((v, i) => dots[i] + v.el.offsetWidth / 2))
    if (width <= maxWidth) {
      const upH = Math.max(0, ...all.filter((_, i) => i % 2 === 0).map((v) => v.el.offsetHeight)), axis = upH + RISE
      marks.push({ kind: 'axis', x: -24, y: axis - 1.5, w: width + 48, h: 3 })
      all.forEach((v, i) => {
        const up = i % 2 === 0
        at.push({ v, x: dots[i] - v.el.offsetWidth / 2, y: up ? upH - v.el.offsetHeight : axis + RISE })
        marks.push({ kind: 'dot', x: dots[i], y: axis })
        // The date on the other side of the axis from its card, out of the tie's way.
        if (v.card.when) marks.push({ kind: 'when', x: dots[i], y: up ? axis + 20 : axis - 20, text: v.card.when })
        ties.push({ x: dots[i], y: axis, v })
      })
    } else {
      const axisX = Math.max(...all.map(whenW)) + 28
      let y = 0
      for (const v of all) {
        // The dot level with the card's title.
        const dy = y + Math.min(v.el.offsetHeight / 2, 24)
        marks.push({ kind: 'dot', x: axisX, y: dy })
        if (v.card.when) marks.push({ kind: 'when side', x: axisX - 16, y: dy, text: v.card.when })
        ties.push({ x: axisX, y: dy, v })
        at.push({ v, x: axisX + 36, y })
        y += v.el.offsetHeight + 28
      }
      marks.unshift({ kind: 'axis', x: axisX - 1.5, y: -12, w: 3, h: y - 28 + 24 })
    }
    return { at, marks, ties }
  }
  const LAYOUTS = { doc: docLayout, groups: groupsLayout, lanes: lanesLayout, grid: gridLayout, mindmap: mindmapLayout, timeline: timelineLayout }

  /** Draws a layout's marks, and notes the room they take (the view fits them in too). */
  function drawMarks(list) {
    marks.replaceChildren()
    markBox = null
    for (const m of list) {
      const el = document.createElement('div')
      el.className = 'mark ' + m.kind
      el.style.left = m.x + 'px'
      el.style.top = m.y + 'px'
      if (m.w != null) el.style.width = m.w + 'px'
      if (m.h != null) el.style.height = m.h + 'px'
      if (m.text && m.kind.startsWith('lane')) { const b = document.createElement('b'); b.textContent = m.text; el.append(b) }
      else if (m.text) el.textContent = m.text
      marks.append(el)
      const w = el.offsetWidth, h = el.offsetHeight
      const l = m.kind === 'when' ? m.x - w / 2 : m.kind === 'when side' ? m.x - w : m.kind === 'dot' ? m.x - 7 : m.x
      const t = m.kind.startsWith('when') ? m.y - h / 2 : m.kind === 'dot' ? m.y - 7 : m.y
      const b = { l, t, r: l + w, b: t + h }
      markBox = markBox ? { l: Math.min(markBox.l, b.l), t: Math.min(markBox.t, b.t), r: Math.max(markBox.r, b.r), b: Math.max(markBox.b, b.b) } : b
    }
  }
  /** The ties from the time axis to each card, and a mind map's branches: drawn again whenever a card moves. */
  function drawTies() {
    tieLayer.replaceChildren()
    const path = (d, cls, c) => {
      const p = document.createElementNS(NS, 'path')
      p.setAttribute('d', d)
      if (cls) p.setAttribute('class', cls)
      if (c) p.style.setProperty('--c', c)
      tieLayer.append(p)
    }
    for (const t of ties) {
      // To the nearest point of the card, from the edge of the dot.
      const b = boxOf(t.v), x = Math.max(b.l, Math.min(b.r, t.x)), y = Math.max(b.t, Math.min(b.b, t.y))
      const d = Math.hypot(x - t.x, y - t.y)
      if (d <= 9) continue
      path('M' + (t.x + ((x - t.x) * 9) / d) + ' ' + (t.y + ((y - t.y) * 9) / d) + 'L' + x + ' ' + y)
    }
    // In an outline, one line down from under each card to the last that hangs from it, in the hue of the branch
    // the card is on (none for the middle); then each card's own short turn in to it.
    const trunks = new Map()
    for (const b of branches) if (b.elbow) trunks.set(b.from, Math.max(trunks.get(b.from) ?? -Infinity, boxOf(b.to).cy))
    for (const [from, last] of trunks) {
      const A = boxOf(from), on = branches.find((b) => b.to === from)
      path('M' + (A.l + 22) + ' ' + A.b + 'L' + (A.l + 22) + ' ' + (last - 8), 'branch' + (on?.deep ? ' deep' : ''), on?.c)
    }
    for (const { from, to, c, deep, elbow } of branches) {
      if (elbow) {
        const A = boxOf(from), B = boxOf(to), x = A.l + 22
        path('M' + x + ' ' + (B.cy - 8) + 'Q' + x + ' ' + B.cy + ' ' + (x + 8) + ' ' + B.cy + 'L' + B.l + ' ' + B.cy, 'branch' + (deep ? ' deep' : ''), c)
        continue
      }
      // Out of the side facing the card it leads to, in an S to that card's near side.
      const A = boxOf(from), B = boxOf(to), toRight = B.cx >= A.cx
      const x1 = toRight ? A.r : A.l, x2 = toRight ? B.l : B.r, m = (x1 + x2) / 2
      path('M' + x1 + ' ' + A.cy + 'C' + m + ' ' + A.cy + ' ' + m + ' ' + B.cy + ' ' + x2 + ' ' + B.cy, 'branch' + (deep ? ' deep' : ''), c)
    }
  }

  /** Smallest size at which a board still reads; an arrangement is never chosen for fitting the pane below it. */
  const READABLE = 0.75
  // Where each card goes: where the user left it, else where the agent put it, else arranged.
  // A board that fits the pane whole at a readable size is shown whole. A bigger one keeps to the
  // pane's width at that size and runs downwards, to be scrolled one way rather than shrunk.
  function place(useKept) {
    for (const v of cards.values()) unstretch(v)
    const layout = LAYOUTS[data.layout]
    const maxWidth = Math.max(640, (innerWidth - 40) / READABLE)
    // A named layout places every card (and its marks, which stay where it put them); then, as with any layout,
    // a card the user moved goes where they left it, one the agent placed where it said.
    const plan = layout ? layout([...cards.values()], maxWidth) : null
    const shift = (p) => ({ ...p, x: p.x + 40, y: p.y + 70 })
    if (plan) for (const { v, x, y } of plan.at) { v.x = Math.round(x) + 40; v.y = Math.round(y) + 70 }
    drawMarks(plan ? plan.marks.map(shift) : [])
    ties = plan?.ties ? plan.ties.map(shift) : []
    branches = plan?.branches || []
    const free = plan ? [] : [...cards.values()].filter((v) => !(useKept && kept[v.card.id]) && (v.card.x == null || v.card.y == null))
    for (const v of cards.values()) {
      const k = useKept && kept[v.card.id]
      if (k) { v.x = k.x; v.y = k.y }
      else if (v.card.x != null && v.card.y != null) { v.x = v.card.x; v.y = v.card.y }
    }
    if (free.length) {
      const groups = ranksOf(free)
      const tries = groups ? [rankedAcross(groups), clustered(free, maxWidth)] : Array.from({ length: Math.min(4, free.length) }, (_, i) => columns(free, i + 1))
      for (const t of tries) t.scale = fits(t.width, t.height)
      const whole = tries.filter((t) => t.scale >= READABLE)
      const narrow = tries.filter((t) => t.width <= maxWidth)
      const best = whole.length
        ? whole.reduce((a, b) => (b.scale > a.scale + 0.01 ? b : a))
        : narrow.length
          ? narrow.reduce((a, b) => (b.height < a.height ? b : a))
          : tries.reduce((a, b) => (b.width < a.width ? b : a))
      for (const { v, x, y } of best.at) { v.x = Math.round(x) + 40; v.y = Math.round(y) + 70 }
    }
    for (const v of cards.values()) {
      v.el.style.left = v.x + 'px'
      v.el.style.top = v.y + 'px'
    }
    drawLinks()
  }

  // ── arrows: out of the side of one card that faces the other, in a gentle curve, the label on a pill at its middle ──
  const NS = 'http://www.w3.org/2000/svg'
  const boxOf = (v) => ({ l: v.x, t: v.y, r: v.x + v.el.offsetWidth, b: v.y + v.el.offsetHeight, cx: v.x + v.el.offsetWidth / 2, cy: v.y + v.el.offsetHeight / 2 })
  /**
   * Which side of each card an arrow leaves and arrives by: the sides that face each other, across the
   * wider of the gaps between the two cards. Null when the cards overlap (one dragged onto the other).
   */
  function sidesOf(A, B) {
    const gapX = Math.max(B.l - A.r, A.l - B.r), gapY = Math.max(B.t - A.b, A.t - B.b)
    if (gapX > 0 && gapX >= gapY) return B.l >= A.r ? ['r', 'l'] : ['l', 'r']
    if (gapY > 0) return B.t >= A.b ? ['b', 't'] : ['t', 'b']
    return null
  }
  /**
   * Where every arrow leaves and arrives, and its curve when it goes straight across. Arrows that share a
   * side of a card are spread along it, in the order of where they lead, so they neither start from one
   * point nor cross each other on the way out. forced names the sides of arrows that are led round other
   * cards instead (they get no curve here).
   */
  function routes(links, forced) {
    const ends = new Map()
    const plan = links.map(({ a, b }, i) => {
      const A = boxOf(a), B = boxOf(b), sides = forced.get(i) || sidesOf(A, B)
      const out = { A, B, sides, led: forced.has(i), from: null, to: null, curve: null }
      if (!sides) return out
      const join = (card, side, other, which) => {
        const key = card.card.id + ' ' + side
        if (!ends.has(key)) ends.set(key, [])
        // Ordered by where the other card is, along this side.
        ends.get(key).push({ out, which, order: side === 'l' || side === 'r' ? other.cy : other.cx })
      }
      join(a, sides[0], B, 'from')
      join(b, sides[1], A, 'to')
      return out
    })
    for (const [key, list] of ends) {
      const side = key.slice(-1)
      list.sort((x, y) => x.order - y.order)
      list.forEach((e, i) => {
        const box = e.which === 'from' ? e.out.A : e.out.B
        const share = (i + 1) / (list.length + 1)
        // Kept off the corners; a lone arrow sits at the middle.
        e.out[e.which] = side === 'l' || side === 'r' ? box.t + 14 + (box.b - box.t - 28) * share : box.l + 14 + (box.r - box.l - 28) * share
      })
    }
    for (const r of plan) {
      const { A, B, sides, from, to } = r
      if (r.led) continue
      if (!sides) {
        const p = { x: A.cx, y: A.cy }, q = { x: B.cx, y: B.cy }
        r.curve = [p, p, q, q]
      } else if (sides[0] === 'r' || sides[0] === 'l') {
        const fwd = sides[0] === 'r'
        const p = { x: fwd ? A.r + 3 : A.l - 3, y: from }, q = { x: fwd ? B.l - 5 : B.r + 5, y: to }
        const k = (q.x - p.x) / 2
        r.curve = [p, { x: p.x + k, y: p.y }, { x: q.x - k, y: q.y }, q]
      } else {
        const down = sides[0] === 'b'
        const p = { x: from, y: down ? A.b + 3 : A.t - 3 }, q = { x: to, y: down ? B.t - 5 : B.b + 5 }
        const k = (q.y - p.y) / 2
        r.curve = [p, { x: p.x, y: p.y + k }, { x: q.x, y: q.y - k }, q]
      }
    }
    return plan
  }
  /** The cards in rows: cards whose heights overlap share a row, however the board was arranged or dragged about. */
  function rowsOf() {
    const all = [...cards.values()].map((v) => ({ v, box: boxOf(v) })).sort((a, b) => a.box.t - b.box.t)
    const rows = []
    for (const it of all) {
      const row = rows[rows.length - 1]
      if (row && it.box.t < row.b) { row.items.push(it); row.b = Math.max(row.b, it.box.b) }
      else rows.push({ t: it.box.t, b: it.box.b, items: [it] })
    }
    const rowOf = new Map()
    rows.forEach((row, i) => {
      row.items.sort((a, b) => a.box.l - b.box.l)
      for (const it of row.items) rowOf.set(it.v, i)
      // The ways through a row: left of its cards, between two of them, right of them.
      row.gaps = [{ outer: -1, edge: row.items[0].box.l, mid: row.items[0].box.l - 40 }]
      for (let k = 1; k < row.items.length; k++) {
        const l = row.items[k - 1].box.r, r = row.items[k].box.l
        if (r - l >= 24) row.gaps.push({ l, r, mid: (l + r) / 2 })
      }
      const last = Math.max(...row.items.map((it) => it.box.r))
      row.gaps.push({ outer: 1, edge: last, mid: last + 40 })
    })
    return { rows, rowOf }
  }
  /**
   * Arrows that cannot go straight (other cards are in the way) are led round them: along the lane between
   * two rows, down a gap between cards, and so on to the row they are for. Every arrow in a lane or a gap
   * gets a track of its own. Gives each such arrow's corner points.
   */
  function ledRound(led, rows, rowOf) {
    const lanes = new Map(), ways = new Map(), tracks = new Map(), trunks = new Map()
    // A track in a lane or a gap; arrows of one group (those leaving one card downwards) share theirs, as one trunk.
    const use = (map, key, group) => {
      const k = key + '|' + group
      if (!tracks.has(k)) { const n = map.get(key) || 0; map.set(key, n + 1); tracks.set(k, n) }
      return tracks.get(k)
    }
    const plans = led.map(({ a, b, r }, n) => {
      const ra = rowOf.get(a), rb = rowOf.get(b)
      if (ra === rb) return { r, same: true, steps: [{ lane: ra, track: use(lanes, ra, 'one ' + n) }] }
      const up = ra > rb, top = Math.min(ra, rb), bottom = Math.max(ra, rb)
      const group = up ? 'one ' + n : 'from ' + a.card.id
      // The trunk leaves by the place of the group's first arrow.
      if (!up && !trunks.has(a)) trunks.set(a, r.from)
      // Worked out downwards, from the upper card to the lower; an arrow that points up is the same way, walked back.
      const xTop = up ? r.to : trunks.get(a), xBottom = up ? r.from : r.to
      const steps = []
      let x = xTop
      for (let m = top; m < bottom; m++) {
        steps.push({ lane: m, track: use(lanes, m, group) })
        if (m + 1 < bottom) {
          // Through the next row by the gap that takes it least out of its way (a trunk keeps to the nearest, whatever its branches are for).
          const gaps = rows[m + 1].gaps
          const cost = (g) => Math.abs(g.mid - x) + (up ? Math.abs(g.mid - xBottom) : 0)
          let best = 0
          gaps.forEach((g, i) => { if (cost(g) < cost(gaps[best])) best = i })
          steps.push({ row: m + 1, gap: best, track: use(ways, m + 1 + ':' + best, group) })
          x = gaps[best].mid
        }
      }
      return { r, up, steps, xTop, xBottom }
    })
    const laneY = (m, track) => {
      const top = rows[m].b, bottom = rows[m + 1] ? rows[m + 1].t : top + 110
      return top + ((bottom - top) * (track + 1)) / (lanes.get(m) + 1)
    }
    const wayX = (m, gi, track) => {
      const g = rows[m].gaps[gi], n = ways.get(m + ':' + gi)
      return g.outer ? g.edge + g.outer * (26 + track * 14) : g.l + ((g.r - g.l) * (track + 1)) / (n + 1)
    }
    return plans.map((p) => {
      const { A, B } = p.r
      if (p.same) {
        const y = laneY(p.steps[0].lane, p.steps[0].track)
        return [{ x: p.r.from, y: A.b + 3 }, { x: p.r.from, y }, { x: p.r.to, y }, { x: p.r.to, y: B.b + 5 }]
      }
      const upper = p.up ? B : A, lower = p.up ? A : B
      const pts = [{ x: p.xTop, y: upper.b }]
      let x = p.xTop, y = upper.b
      for (const st of p.steps) {
        if (st.lane != null) { y = laneY(st.lane, st.track); pts.push({ x, y }) }
        else { x = wayX(st.row, st.gap, st.track); pts.push({ x, y }) }
      }
      pts.push({ x: p.xBottom, y }, { x: p.xBottom, y: lower.t })
      if (p.up) pts.reverse()
      // Off the card it leaves, and short of the one it points at.
      const first = pts[0], end = pts[pts.length - 1]
      first.y += p.up ? -3 : 3
      end.y += p.up ? 5 : -5
      return pts
    })
  }
  const unit = (p, q) => { const dx = q.x - p.x, dy = q.y - p.y, n = Math.hypot(dx, dy) || 1; return { x: dx / n, y: dy / n } }
  /** A path through corner points, each corner rounded. */
  function rounded(pts) {
    const p = pts.filter((q, i) => !i || Math.abs(q.x - pts[i - 1].x) > 0.5 || Math.abs(q.y - pts[i - 1].y) > 0.5)
    let d = 'M' + p[0].x + ' ' + p[0].y
    for (let i = 1; i < p.length - 1; i++) {
      const a = p[i - 1], b = p[i], c = p[i + 1]
      const r = Math.min(10, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2)
      const u = unit(b, a), w = unit(b, c)
      d += 'L' + (b.x + u.x * r) + ' ' + (b.y + u.y * r) + 'Q' + b.x + ' ' + b.y + ' ' + (b.x + w.x * r) + ' ' + (b.y + w.y * r)
    }
    return { d: d + 'L' + p[p.length - 1].x + ' ' + p[p.length - 1].y, pts: p }
  }
  /** A point on a line through corner points, t from 0 (its start) to 1 (its end) by length. */
  function onLine(p, t) {
    const lens = p.slice(1).map((q, i) => Math.hypot(q.x - p[i].x, q.y - p[i].y))
    let left = lens.reduce((a, b) => a + b, 0) * Math.min(1, Math.max(0, t))
    for (let i = 0; i < lens.length; i++) {
      if (left <= lens[i] || i === lens.length - 1) { const k = lens[i] ? left / lens[i] : 0; return { x: p[i].x + (p[i + 1].x - p[i].x) * k, y: p[i].y + (p[i + 1].y - p[i].y) * k } }
      left -= lens[i]
    }
    return p[0]
  }
  /** A point on a curve of four points, t from 0 (its start) to 1 (its end). */
  const onCurve = (c, t) => {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t
    return { x: a * c[0].x + b * c[1].x + d * c[2].x + e * c[3].x, y: a * c[0].y + b * c[1].y + d * c[2].y + e * c[3].y }
  }
  const labels = $('labels')
  function drawLinks() {
    svg.querySelectorAll('g').forEach((g) => g.remove())
    labels.replaceChildren()
    const taken = [...cards.values()].map((v) => { const b = boxOf(v); return { l: b.l - 4, t: b.t - 4, r: b.r + 4, b: b.b + 4 } })
    const free = (box) => taken.every((o) => box.r < o.l || o.r < box.l || box.b < o.t || o.b < box.t)
    const make = (name, attrs, parent, text) => {
      const el = document.createElementNS(NS, name)
      for (const k in attrs) el.setAttribute(k, attrs[k])
      if (text != null) el.textContent = text
      parent.append(el)
      return el
    }
    drawTies()
    // (a mind map's links are its branches, drawn above instead of as arrows)
    const drawn = data.layout === 'mindmap' ? [] : (data.links || []).map((l) => ({ l, a: cards.get(l.from), b: cards.get(l.to) })).filter((x) => x.a && x.b && x.a !== x.b)
    const boxes = [...cards.values()].map((v) => ({ v, box: boxOf(v) }))
    // Straight across first. An arrow that would then pass behind other cards (it would seem to leave the card it
    // passes, and nobody could follow it) is led round them instead: it leaves by the bottom, arrives by the top.
    const { rows, rowOf } = rowsOf()
    const forced = new Map()
    routes(drawn, forced).forEach((r, i) => {
      const { a, b } = drawn[i]
      const behind = [0.15, 0.25, 0.35, 0.5, 0.65, 0.75, 0.85].some((t) => {
        const m = onCurve(r.curve, t)
        return boxes.some(({ v, box }) => v !== a && v !== b && m.x > box.l - 2 && m.x < box.r + 2 && m.y > box.t - 2 && m.y < box.b + 2)
      })
      if (!behind) return
      const ra = rowOf.get(a), rb = rowOf.get(b)
      forced.set(i, ra === rb ? ['b', 'b'] : ra < rb ? ['b', 't'] : ['t', 'b'])
    })
    const plan = routes(drawn, forced)
    const led = drawn.map((x, i) => ({ ...x, r: plan[i], i })).filter((x) => x.r.led)
    const corners = new Map(ledRound(led, rows, rowOf).map((pts, k) => [led[k].i, pts]))
    // Arrows that leave one card as a trunk and say the same thing say it once.
    const said = new Set()
    for (const [i, { l, a }] of drawn.entries()) {
      const g = make('g', {}, svg)
      let at
      if (corners.has(i)) {
        const line = rounded(corners.get(i))
        make('path', { d: line.d, 'marker-end': 'url(#head)' }, g)
        at = (t) => onLine(line.pts, t)
      } else {
        const c = plan[i].curve
        make('path', { d: 'M' + c[0].x + ' ' + c[0].y + 'C' + c[1].x + ' ' + c[1].y + ' ' + c[2].x + ' ' + c[2].y + ' ' + c[3].x + ' ' + c[3].y, 'marker-end': 'url(#head)' }, g)
        at = (t) => onCurve(c, t)
      }
      if (!l.label) continue
      if (corners.has(i)) {
        const once = a.card.id + ' ' + l.label
        if (said.has(once)) continue
        said.add(once)
      }
      const lg = make('g', {}, labels)
      const t = make('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' }, lg, l.label)
      const w = t.getComputedTextLength() + 18
      // On the arrow, as near its middle as is clear of every card and label; then just beside it
      // (a gap between cards is often narrower than the label).
      let place = at(0.5)
      const beside = [[0, 0], [w / 2 + 10, 0], [-w / 2 - 10, 0], [0, 18], [0, -18], [w / 2 + 10, 18], [-w / 2 - 10, 18], [w / 2 + 10, -18], [-w / 2 - 10, -18], [0, 36], [0, -36], [w + 20, 0], [-w - 20, 0]]
      search: for (const [dx, dy] of beside) {
        for (let step = 0; step <= 23; step++) {
          // 0.5, then alternately a little before and a little after it, out to near both ends.
          const p = at(0.5 + (step % 2 ? -1 : 1) * Math.ceil(step / 2) * 0.04), m = { x: p.x + dx, y: p.y + dy }
          if (free({ l: m.x - w / 2, t: m.y - 11, r: m.x + w / 2, b: m.y + 11 })) { place = m; break search }
        }
      }
      taken.push({ l: place.x - w / 2 - 2, t: place.y - 13, r: place.x + w / 2 + 2, b: place.y + 13 })
      t.setAttribute('x', place.x)
      t.setAttribute('y', place.y)
      lg.insertBefore(make('rect', { x: place.x - w / 2, y: place.y - 11, width: w, height: 22, rx: 11 }, lg), t)
    }
  }

  // ── panning and zooming ──
  let zoom = 1, panX = 0, panY = 0
  // Whether the user has moved or zoomed the view since it was last fitted (then a resize leaves it be).
  let moved = false
  const show = () => {
    world.style.transform = 'translate(' + panX + 'px,' + panY + 'px) scale(' + zoom + ')'
    view.style.backgroundPosition = panX + 'px ' + panY + 'px'
    view.style.backgroundSize = 22 * zoom + 'px ' + 22 * zoom + 'px'
    $('zoom').textContent = Math.round(zoom * 100) + '%'
  }
  const zoomAt = (f, cx, cy) => {
    const z = Math.min(3, Math.max(0.2, zoom * f))
    panX = cx - ((cx - panX) * z) / zoom
    panY = cy - ((cy - panY) * z) / zoom
    zoom = z
    moved = true
    show()
  }
  function fit() {
    const all = [...cards.values()]
    if (!all.length) return show()
    const m = markBox || { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity }
    const x0 = Math.min(m.l, ...all.map((v) => v.x)), y0 = Math.min(m.t, ...all.map((v) => v.y))
    const x1 = Math.max(m.r, ...all.map((v) => v.x + v.el.offsetWidth)), y1 = Math.max(m.b, ...all.map((v) => v.y + v.el.offsetHeight))
    // Below the title and buttons, however many lines they take.
    const top = document.querySelector('header').offsetHeight + 22
    const wide = (innerWidth - 40) / (x1 - x0), tall = (innerHeight - top - 30) / (y1 - y0)
    // Never so small that nothing can be read: a long board fills the width and is scrolled down.
    // (and never below a fifth, whatever the pane: a pane with no room yet would give a size below nothing, drawn mirrored)
    // A note read down one column is not made smaller for its length either: it is read at full size, scrolling.
    zoom = Math.max(0.2, Math.min(1, wide, data.layout === 'doc' ? 1 : Math.max(tall, 0.7)))
    moved = false
    panX = (innerWidth - (x1 - x0) * zoom) / 2 - x0 * zoom
    panY = top + 10 - y0 * zoom
    show()
  }
  view.addEventListener('wheel', (e) => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY / 300), e.clientX, e.clientY)
    else { panX -= e.deltaX; panY -= e.deltaY; moved = true; show() }
  }, { passive: false })

  let drag = null
  view.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.card')
    const handle = card && (e.target.closest('.card > h2') || !card.querySelector(':scope > h2'))
    if (card && !handle) return // inside a card: select text, use its controls
    view.setPointerCapture(e.pointerId)
    if (card) {
      const v = cards.get(card.dataset.id)
      drag = { v, sx: e.clientX, sy: e.clientY, x: v.x, y: v.y }
      card.classList.add('dragging')
    } else {
      drag = { sx: e.clientX, sy: e.clientY, x: panX, y: panY }
      view.classList.add('panning')
    }
  })
  view.addEventListener('pointermove', (e) => {
    if (!drag) return
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy
    if (drag.v) {
      drag.v.x = Math.round(drag.x + dx / zoom)
      drag.v.y = Math.round(drag.y + dy / zoom)
      drag.v.el.style.left = drag.v.x + 'px'
      drag.v.el.style.top = drag.v.y + 'px'
      drawLinks()
    } else {
      panX = drag.x + dx
      panY = drag.y + dy
      moved = true
      show()
    }
  })
  const drop = () => {
    if (drag?.v) {
      drag.v.el.classList.remove('dragging')
      kept[drag.v.card.id] = { x: drag.v.x, y: drag.v.y }
      keep()
    }
    drag = null
    view.classList.remove('panning')
  }
  view.addEventListener('pointerup', drop)
  view.addEventListener('pointercancel', drop)
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea, [contenteditable]')) return
    if (e.key === 'f' || e.key === 'F') fit()
    else if (e.key === '+' || e.key === '=') zoomAt(1.2, innerWidth / 2, innerHeight / 2)
    else if (e.key === '-') zoomAt(1 / 1.2, innerWidth / 2, innerHeight / 2)
  })
  $('fit').onclick = fit
  $('in').onclick = () => zoomAt(1.2, innerWidth / 2, innerHeight / 2)
  $('out').onclick = () => zoomAt(1 / 1.2, innerWidth / 2, innerHeight / 2)
  $('theme').onclick = () => {
    const names = Object.keys(THEMES)
    theme = names[(names.indexOf(theme) + 1) % names.length]
    try { localStorage.setItem('yagura-board-theme', theme) } catch {}
    applyTheme()
    // Type and borders differ between themes, so cards are measured and arranged again.
    place(true); fit()
  }
  $('reset').onclick = () => { for (const k of Object.keys(kept)) delete kept[k]; keep(); place(false); fit() }
  // Pictures in cards change their height once loaded: the arrows follow.
  for (const img of world.querySelectorAll('img')) img.addEventListener('load', drawLinks)
  // Fonts arriving change what cards measure.
  document.fonts?.ready.then(arrange)

  // A board can be loaded before its pane has any room (a tab not shown yet, a pane still opening): arranging for
  // that would lay everything out for a sliver. It waits for room, and is arranged again whenever the pane changes
  // size — unless the user has moved the view since, which is then left where they put it.
  let arrangedFor = null
  function arrange() {
    if (innerWidth < 160 || innerHeight < 160) return
    arrangedFor = innerWidth + 'x' + innerHeight
    place(true)
    fit()
  }
  let resized
  addEventListener('resize', () => {
    clearTimeout(resized)
    resized = setTimeout(() => {
      if (arrangedFor === innerWidth + 'x' + innerHeight) return
      if (!arrangedFor || !moved) arrange()
    }, 120)
  })
  arrange()
</script>
</html>
`
}
