// The whiteboard an agent draws (bridge/src/board.ts): its file name, and a page that carries the cards safely.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BOARD_LAYOUTS, boardHtml, boardSlug } from '../../bridge/src/board.ts'
import { BOARD_GUIDE, BOARD_PARTS, partsBoard, partsReference } from '../../bridge/src/board-parts.ts'

test('a board is named after its title, in any language', () => {
  assert.equal(boardSlug('Login flow'), 'login-flow')
  assert.equal(boardSlug('会議室の 予約フロー!'), '会議室の-予約フロー')
  assert.equal(boardSlug('ＡＢＣ　設計'), 'abc-設計', '全角は半角に')
  assert.equal(boardSlug('!!!'), 'board')
  assert.ok(boardSlug('x'.repeat(200)).length <= 60)
})

test('the page carries the board as data, so nothing in a card can break out of it', () => {
  const html = boardHtml(
    {
      title: 'A <b>"plan"</b>',
      cards: [{ id: 'a', title: 'Start', html: '<p>Hi</p></script><script>alert(1)</script>' }, { id: 'b', text: 'line two' }],
      links: [{ from: 'a', to: 'b', label: 'then' }],
    },
    'p6/plan',
  )
  assert.match(html, /<title>A &lt;b&gt;&quot;plan&quot;&lt;\/b&gt;<\/title>/)
  assert.doesNotMatch(html, /<\/script><script>alert/)
  const data = JSON.parse(/<script type="application\/json" id="data">(.*)<\/script>/.exec(html)![1])
  assert.equal(data.cards[0].html, '<p>Hi</p></script><script>alert(1)</script>', '中身はそのまま')
  assert.equal(data.cards[1].text, 'line two')
  assert.equal(data.key, 'p6/plan', '並べ替えを覚える鍵')
  assert.deepEqual(data.links, [{ from: 'a', to: 'b', label: 'then' }])
})

test("the page's script is valid, whatever was last added to it", () => {
  const html = boardHtml(partsBoard(), 'k')
  const script = html.split('<script>')[1].split('</script>')[0]
  assert.doesNotThrow(() => new Function(script), 'a stray newline or backtick in the template breaks every board')
})

test('every layout is explained in the guide and laid out by the page', () => {
  for (const layout of BOARD_LAYOUTS) {
    assert.match(BOARD_GUIDE, new RegExp(`${layout} (\\(the default\\) )?= `), `the guide says what ${layout} is for`)
    const html = boardHtml({ title: 't', layout, cards: [{ id: 'a', group: 'g', when: '2024' }] }, 'k')
    const script = html.split('<script>')[1].split('</script>')[0]
    assert.doesNotThrow(() => new Function(script), layout)
    if (layout !== 'auto') assert.match(script, new RegExp(`\\b${layout}: ${layout}Layout\\b`), `the page lays out ${layout}`)
  }
  const data = (html: string) => JSON.parse(html.split('<script type="application/json" id="data">')[1].split('</script>')[0])
  const drawn = data(boardHtml({ title: 't', layout: 'timeline', cards: [{ id: 'a', when: '2024', group: 'x' }] }, 'k'))
  assert.equal(drawn.layout, 'timeline')
  assert.deepEqual(drawn.cards[0], { id: 'a', when: '2024', group: 'x' }, 'a card keeps its group and its when')
})

test('where the user put cards is kept apart for each layout', () => {
  const script = boardHtml({ title: 't', cards: [{ id: 'a' }] }, 'k').split('<script>')[1]
  // (a board drawn first with arrows and again as a mind map must not open with the cards where they were dragged before)
  assert.match(script, /const KEEP = 'yagura-board:' \+ data\.key \+ \(data\.layout && data\.layout !== 'auto' \? ':' \+ data\.layout : ''\)/)
})

test('every part agents are told of is named in the guide, written in the reference and styled by the page', () => {
  const html = boardHtml({ title: 't', cards: [{ id: 'a' }] }, 'k')
  const css = html.split('<style>')[1].split('</style>')[0]
  assert.equal(new Set(BOARD_PARTS.map((p) => p.name)).size, BOARD_PARTS.length, 'names are unique')
  const reference = partsReference()
  for (const part of BOARD_PARTS) {
    assert.match(BOARD_GUIDE, new RegExp(`[ ,]${part.name}[,;.]`), `the guide names ${part.name}`)
    assert.ok(reference.includes(`${part.name} — ${part.use}`), `the reference explains ${part.name}`)
    // Every class its example uses has a rule in the page (an example is also what agents copy).
    for (const m of part.html.matchAll(/class="([^"]+)"/g)) for (const cls of m[1].split(' ')) assert.match(css, new RegExp(`\\.${cls}(?![\\w-])`), `${part.name}: .${cls} is styled`)
  }
})

test('the sample board shows every part, a card a group', () => {
  const board = partsBoard()
  assert.deepEqual(board.cards.map((c) => c.title), ['Text', 'Data', 'Diagrams', 'Decisions', 'Mock-ups'])
  for (const part of BOARD_PARTS) assert.ok(board.cards.some((c) => c.html!.includes(`<code>${part.name}</code>`)), part.name)
  assert.equal(board.links, undefined, 'parts are not a flow: no arrows')
})

test('a board carries the look it was drawn with; each look is in the sheet', () => {
  const data = (html: string) => JSON.parse(/<script type="application\/json" id="data">(.*)<\/script>/.exec(html)![1])
  assert.equal(data(boardHtml({ title: 't', cards: [{ id: 'a' }] }, 'k')).theme, 'note')
  const ink = boardHtml({ title: 't', cards: [{ id: 'a' }] }, 'k', 'ink')
  assert.equal(data(ink).theme, 'ink')
  for (const t of ['ink', 'draft']) assert.match(ink, new RegExp(`\\[data-theme=${t}\\]`))
})
