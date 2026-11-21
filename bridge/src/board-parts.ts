// The whiteboard's design system as agents are told it: the rules for a board, and the parts a
// card's HTML can be built from. One list serves three readers — the tool's description (the
// rules and the parts' names), `whiteboard_parts` (how each part is written), and the sample
// board that shows them all — so what agents are told and what the page styles cannot drift apart.
import type { Board } from "./board.ts"

export type Part = {
  name: string
  group: "Text" | "Data" | "Diagrams" | "Decisions" | "Mock-ups"
  /** When to reach for it, in a few words. */
  use: string
  /** How it is written; also what the sample board shows. */
  html: string
}

export const BOARD_PARTS: Part[] = [
  // ── Text
  { name: "lead", group: "Text", use: "the one-sentence point of a note card, before short paragraphs", html: `<p class="lead">The point, in one sentence.</p><p>Then a short paragraph that explains it.</p>` },
  { name: "muted", group: "Text", use: "an aside under the main text", html: `<p class="muted">An aside, smaller and dimmer.</p>` },
  { name: "callout", group: "Text", use: "something to notice; add ok, warn or bad for its kind", html: `<div class="callout warn"><b>Careful</b>: this resets on reload.</div>` },
  { name: "chip", group: "Text", use: "a status or a tag; ok, warn, bad or info colours it", html: `<span class="chip ok">Done</span> <span class="chip warn">Open</span> <span class="chip bad">Blocked</span> <span class="chip info">v2</span> <span class="chip">Draft</span>` },
  { name: "steps", group: "Text", use: "steps in order, numbered", html: `<ol class="steps"><li>Open the page</li><li>Choose a plan</li><li>Confirm</li></ol>` },
  { name: "kv", group: "Text", use: "facts as key and value", html: `<dl class="kv"><dt>Owner</dt><dd>Platform team</dd><dt>Since</dt><dd>2024</dd></dl>` },
  { name: "blockquote", group: "Text", use: "someone's words, or a line from a document", html: `<blockquote>Users could not find the export button.</blockquote>` },
  { name: "kbd", group: "Text", use: "a key to press", html: `<p>Press <kbd>⌘</kbd> <kbd>K</kbd> to search.</p>` },
  { name: "pre", group: "Text", use: "code, as written", html: `<pre>const total = computed(() => price.value * 1.1)</pre>` },
  { name: "diff", group: "Text", use: "code before and after: lines starting with + or - are coloured", html: `<pre class="diff"> function total(p) {\n-  return p * 1.08\n+  return p * TAX_RATE\n }</pre>` },
  { name: "cols", group: "Text", use: "two blocks side by side (cols three for three)", html: `<div class="cols"><div><b>Before</b><p>One long form.</p></div><div><b>After</b><p>Three short steps.</p></div></div>` },

  // ── Data
  { name: "table", group: "Data", use: "a comparison; short cells never wrap, td class=num right-aligns", html: `<table><tr><th>Plan</th><th>Seats</th><th>Price</th></tr><tr><td>Team</td><td class="num">10</td><td class="num">$40</td></tr><tr><td>Business</td><td class="num">50</td><td class="num">$150</td></tr></table>` },
  { name: "stats", group: "Data", use: "a few numbers that matter, large", html: `<div class="stats"><div><b>38%</b>faster load</div><div><b>1.2s</b>median</div><div><b>3</b>regressions</div></div>` },
  { name: "bars", group: "Data", use: "values compared as bars: --v is the share out of 100", html: `<div class="bars"><div style="--v:72"><span>Search</span><i></i><b>72%</b></div><div style="--v:41"><span>Browse</span><i></i><b>41%</b></div><div style="--v:9"><span>Other</span><i></i><b>9%</b></div></div>` },
  { name: "swatches", group: "Data", use: "colours of a design, each with its name", html: `<div class="swatches"><span style="--c:#143cc8">Primary<br>#143CC8</span><span style="--c:#e8f1ff">Tint<br>#E8F1FF</span><span style="--c:#1f2430">Ink<br>#1F2430</span></div>` },
  { name: "line chart", group: "Data", use: "a trend over time, up to 4 series: a table whose first column is the x axis and each further column a series (th names it); drawn as lines with a legend", html: `<table class="chart line"><tr><th>Month</th><th>Signups</th><th>Cancels</th></tr><tr><td>Apr</td><td>120</td><td>14</td></tr><tr><td>May</td><td>165</td><td>18</td></tr><tr><td>Jun</td><td>150</td><td>15</td></tr><tr><td>Jul</td><td>284</td><td>21</td></tr></table>` },
  { name: "column chart", group: "Data", use: "amounts per category, written like a line chart (up to 4 series side by side); short category names, else use bars", html: `<table class="chart column"><tr><th>Plan</th><th>2025</th><th>2026</th></tr><tr><td>Free</td><td>820</td><td>760</td></tr><tr><td>Team</td><td>310</td><td>450</td></tr><tr><td>Business</td><td>95</td><td>160</td></tr></table>` },
  { name: "share chart", group: "Data", use: "one whole split into up to 6 parts, as one bar with each part's share: a name and an amount a row (fold the rest into Other)", html: `<table class="chart share"><tr><th>Source</th><th>Visits</th></tr><tr><td>Search</td><td>4,600</td></tr><tr><td>Direct</td><td>2,900</td></tr><tr><td>Social</td><td>1,700</td></tr><tr><td>Other</td><td>300</td></tr></table>` },
  { name: "pie chart", group: "Data", use: "one whole split into 2-5 parts, as a ring with the total in the middle and each part's share and amount beside it; written like a share chart (which shows small differences better)", html: `<table class="chart pie"><tr><th>Plan</th><th>Users</th></tr><tr><td>Free</td><td>760</td></tr><tr><td>Team</td><td>450</td></tr><tr><td>Business</td><td>160</td></tr><tr><td>Enterprise</td><td>30</td></tr></table>` },
  { name: "sparkline", group: "Data", use: "a small trend beside a number (in stats): data-values, oldest first, separated by spaces", html: `<div class="stats"><div><b>1.2s</b>median load<span class="spark" data-values="2.1 1.9 2.0 1.6 1.5 1.3 1.2"></span></div><div><b>284</b>signups in July<span class="spark" data-values="120 165 150 210 284"></span></div></div>` },
  { name: "heatmap", group: "Data", use: "a grid of numbers shaded by size: when or where something happens most", html: `<table class="heat"><tr><th></th><th>Mon</th><th>Tue</th><th>Wed</th><th>Thu</th><th>Fri</th></tr><tr><td>Morning</td><td>12</td><td>18</td><td>25</td><td>22</td><td>9</td></tr><tr><td>Afternoon</td><td>30</td><td>41</td><td>38</td><td>45</td><td>16</td></tr></table>` },

  // ── Diagrams
  { name: "flow", group: "Diagrams", use: "a few stages in a line, joined by arrows", html: `<div class="flow"><span>Request</span><span>Cache</span><span>Server</span></div>` },
  { name: "seq", group: "Diagrams", use: "who sends what to whom, in order (a sequence diagram); class=back for a reply, data-at for something one of them does itself", html: `<ol class="seq" data-actors="Browser|App|Server"><li data-from="Browser" data-to="App">Sign in</li><li data-from="App" data-to="Server">Check the password</li><li data-from="Server" data-to="App" class="back">OK</li><li data-at="App">Start a session</li></ol>` },
  { name: "layers", group: "Diagrams", use: "what sits on what: layers of a system, top first", html: `<div class="layers"><div>Screen<small>Vue components</small></div><div>API<small>REST, JSON</small></div><div>Database<small>PostgreSQL</small></div></div>` },
  { name: "parts", group: "Diagrams", use: "what something is made of, as a bar in segments", html: `<div class="parts"><span>Header<small>how it is signed</small></span><span>Payload<small>who, for whom, until when</small></span><span>Signature<small>made with the key</small></span></div>` },
  { name: "tree", group: "Diagrams", use: "a hierarchy: folders and files, a menu, an org", html: `<ul class="tree"><li>src<ul><li>main.ts</li><li>components<ul><li>AppButton.vue</li><li>SortMenu.vue</li></ul></li></ul></li></ul>` },
  { name: "timeline", group: "Diagrams", use: "what happened, or is planned, when", html: `<ol class="timeline"><li><b>April</b>Design agreed</li><li><b>May</b>Built behind a flag</li><li><b>June</b>Released to everyone</li></ol>` },
  { name: "stepper", group: "Diagrams", use: "how far along a process is: done for finished steps, on for the current one", html: `<ol class="stepper"><li class="done">Cart</li><li class="on">Payment</li><li>Confirm</li></ol>` },
  { name: "gantt", group: "Diagrams", use: "a schedule: data-scale names the periods, data-span the ones a task takes (2-3, or by name); ok, warn or bad colours it", html: `<ol class="gantt" data-scale="Apr|May|Jun|Jul"><li data-span="1-2" class="ok">Design</li><li data-span="2-3">Build</li><li data-span="Jul" class="warn">Beta</li></ol>` },
  { name: "figure", group: "Diagrams", use: "a caption under a diagram, saying what it shows", html: `<figure><div class="flow"><span>A</span><span>B</span></div><figcaption>Solid boxes are services we run.</figcaption></figure>` },

  // ── Decisions
  { name: "options", group: "Decisions", use: "choices side by side; class=pick on the one recommended", html: `<div class="options"><section class="pick"><h4>One page</h4><p>Everything visible; long on a phone.</p></section><section><h4>Wizard</h4><p>Short steps; more taps.</p></section></div>` },
  { name: "pros", group: "Decisions", use: "what speaks for something", html: `<ul class="pros"><li>No migration needed</li><li>Works offline</li></ul>` },
  { name: "cons", group: "Decisions", use: "what speaks against it", html: `<ul class="cons"><li>Slower first load</li><li>Two code paths for a while</li></ul>` },
  { name: "quadrant", group: "Decisions", use: "things placed on two axes (a 2×2): --x and --y from 0 to 100, data-x and data-y name the axes, em the corners (top left first)", html: `<div class="quadrant" data-x="Effort" data-y="Impact"><em>Quick wins</em><em>Big bets</em><em>Fill-ins</em><em>Time sinks</em><span style="--x:22;--y:78">Cache results</span><span style="--x:74;--y:84">Rewrite search</span><span style="--x:30;--y:24">Rename menu</span></div>` },

  // ── Mock-ups
  { name: "mock", group: "Mock-ups", use: "a window frame for a screen mock-up (class=bar is its title); it keeps light colours in every theme", html: `<div class="mock"><div class="bar">Settings</div><div class="field">Email</div><div class="btn primary">Save</div> <div class="btn">Cancel</div></div>` },
  { name: "phone", group: "Mock-ups", use: "the same as a phone: mock phone", html: `<div class="mock phone"><div class="bar">Inbox</div><div class="row"><span>Mentions</span><span class="chip info">3</span></div><div class="row"><span>Archive</span><span></span></div></div>` },
  { name: "field", group: "Mock-ups", use: "a text field, showing its placeholder or value", html: `<div class="mock"><div class="field">name@example.com</div></div>` },
  { name: "btn", group: "Mock-ups", use: "a button; btn primary for the main one", html: `<div class="mock"><div><span class="btn primary">Send</span> <span class="btn">Back</span></div></div>` },
  { name: "row", group: "Mock-ups", use: "a line of a settings list: a label left, a control right", html: `<div class="mock"><div class="row"><span>Email notifications</span><span class="toggle on"></span></div><div class="row"><span>Push notifications</span><span class="toggle"></span></div></div>` },
  { name: "toggle", group: "Mock-ups", use: "a switch; toggle on when it is on", html: `<div class="mock"><div><span class="toggle on"></span> <span class="toggle"></span></div></div>` },
  { name: "check", group: "Mock-ups", use: "a checkbox; check on when ticked", html: `<div class="mock"><div><span class="check on"></span>Weekdays <span class="check"></span>Weekends</div></div>` },
  { name: "radio", group: "Mock-ups", use: "one choice of several; radio on for the chosen", html: `<div class="mock"><div><span class="radio on"></span>Any time <span class="radio"></span>Set hours</div></div>` },
  { name: "select", group: "Mock-ups", use: "a drop-down, showing what is chosen", html: `<div class="mock"><div><span class="select">9:00</span> – <span class="select">18:00</span></div></div>` },
  { name: "tabs", group: "Mock-ups", use: "tabs across the top; on for the one shown", html: `<div class="mock"><div class="tabs"><span class="on">General</span><span>Members</span><span>Billing</span></div><div class="field">Team name</div></div>` },
  { name: "img", group: "Mock-ups", use: "where a picture goes", html: `<div class="mock"><div class="img">Photo 16:9</div></div>` },
  { name: "pin", group: "Mock-ups", use: "a numbered mark on a mock-up, explained in a list (ol class=pins) beside it", html: `<div class="mock"><div class="field">Search <span class="pin">1</span></div><div class="btn primary">Go <span class="pin">2</span></div></div><ol class="pins"><li>Focused when the page opens</li><li>Disabled until something is typed</li></ol>` },
]

const GROUPS = ["Text", "Data", "Diagrams", "Decisions", "Mock-ups"] as const

/** What the tool's description tells every agent: how to make a board, and what parts there are. */
export const BOARD_GUIDE =
  "Design rules: one idea per card, a short title, at most ~6 lines or rows; split rather than shrink. " +
  "Aim for 5-9 cards: a board is read top to bottom by scrolling, so more cards means a longer scroll, not smaller type — " +
  "past about 10, leave out what the user did not ask about or make a second board. " +
  "A board should teach, not only list: mix card kinds — a note card that explains in prose (the point in one sentence, then short paragraphs, " +
  "an everyday analogy where it helps), diagrams, then the steps or tables. " +
  "Choose the layout by what the board holds — cards with arrows suit only a flow: " +
  "auto (the default) = a flow, or how parts connect, laid out along the arrows; " +
  "doc = an explanation read top to bottom (a note, how something works, a walkthrough), one column; " +
  "groups = things side by side under headings (options, categories, a kanban, before/after): card.group names the column, cards with none lead above; " +
  "lanes = a process across people or systems: card.group names the lane, arrows give the order across; " +
  "grid = many small items of one kind (a cheat sheet, a glossary, a catalogue), tiles of one size: card.group names sections; " +
  "mindmap = a topic and what branches off it: the first card is the centre, a link hangs one card under another (no labels); " +
  "timeline = events in time: cards in time order, card.when on the axis (a date, a version). " +
  "A few options compared over several criteria are one table in a card, not a layout. " +
  "Arrows are for flow only: an arrow says 'leads to' — the next step, cause to effect, a whole to its part — with a 1-3 word label. " +
  "Do not draw one because two cards are merely related, compared or mentioned together, or to hang a caveat or an open question on something: " +
  "nearness says that. In auto, a card with no arrow is placed right under the card before it in the list, so list the cards in reading order " +
  "and put a comparison or a caveat straight after what it is about. Keep to a spine: most cards have one arrow in and one or two out, " +
  "and a board has fewer arrows than cards. Linked cards are laid out along the arrows. " +
  "Colour by meaning, the same throughout a board: white = neutral or a mock-up, blue = system or facts, green = done or decided, " +
  "yellow = open question or to-do, pink = problem or risk, purple = flow or plan, gray = background or aside. " +
  "Leave out w, x and y unless needed: cards size themselves and are arranged to fit the pane. " +
  "A card's HTML is built from the board's parts rather than inline styles — call whiteboard_parts once before drawing, for how each is written: " +
  GROUPS.map((g) => `${g.toLowerCase()}: ${BOARD_PARTS.filter((p) => p.group === g).map((p) => p.name).join(", ")}`).join("; ") +
  ". Inline SVG only for a diagram no part can make (set its width attribute; text 12-13px)."

/** How every part is written, for an agent about to draw. */
export function partsReference(): string {
  const out = ["The whiteboard's parts. Use them as the HTML of cards; they are styled in every theme. Combine them freely (a chip in a table cell, a flow inside a figure)."]
  for (const g of GROUPS) {
    out.push("", `## ${g}`)
    for (const p of BOARD_PARTS.filter((x) => x.group === g)) out.push(`${p.name} — ${p.use}`, `  ${p.html.replace(/\n/g, "\\n")}`)
  }
  return out.join("\n")
}

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)

/** A board that shows every part, as it looks and as it is written: one card a group. */
export function partsBoard(): Board {
  const colors = { Text: "white", Data: "blue", Diagrams: "purple", Decisions: "green", "Mock-ups": "gray" } as const
  return {
    title: "Whiteboard parts",
    cards: GROUPS.map((g) => ({
      id: g.toLowerCase(),
      title: g,
      color: colors[g],
      html: BOARD_PARTS.filter((p) => p.group === g)
        .map((p) => `<h3><code>${p.name}</code> <span class="muted">${escapeHtml(p.use)}</span></h3>${p.html}`)
        .join(""),
    })),
  }
}
