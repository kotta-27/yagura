// The whiteboard's layouts other than cards with arrows (doc, groups, lanes, grid, mindmap, timeline): each board
// is drawn as an agent would, measured as the whiteboard tool measures it (nothing on anything, nothing cut off),
// checked for what makes its layout (cards in their column or lane, tiles of one size, a branch for each card,
// dates in order on the axis), and shot.
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const { boardHtml } = await import('../../../bridge/src/board.ts')
const { BOARD_CHECK } = await import('../../../bridge/src/board-check.ts')

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

const BOARDS = {
  doc: {
    title: 'How a refresh token works',
    layout: 'doc',
    cards: [
      { id: 'point', title: 'The point', html: '<p class="lead">An access token is short-lived on purpose; the refresh token gets a new one without asking the user again.</p>' },
      { id: 'why', title: 'Why two tokens', html: '<p>Like a day pass and a membership card: the pass gets you in today, the card gets you a new pass tomorrow.</p><ul><li>Access token: minutes, sent with every request</li><li>Refresh token: days, sent only to the auth server</li></ul>' },
      { id: 'steps', title: 'What happens', color: 'purple', html: '<ol class="steps"><li>The API answers 401</li><li>The app sends the refresh token</li><li>The auth server returns a new pair</li><li>The app retries the request</li></ol>' },
      { id: 'risk', title: 'Watch out', color: 'pink', html: '<p>A stolen refresh token is worth more than an access token: rotate it on every use.</p>' },
      // Wider than a narrow pane: drawn smaller in its card rather than making the whole note smaller.
      { id: 'seq', title: 'Who asks whom', color: 'blue', html: '<ol class="seq" data-actors="Browser|App|Auth server|API"><li data-from="Browser" data-to="App">Open the dashboard</li><li data-from="App" data-to="API">Fetch the projects with the access token</li><li data-from="API" data-to="App" class="back">401 Unauthorized, the token has expired</li><li data-from="App" data-to="Auth server">Send the refresh token to get a new pair</li><li data-from="Auth server" data-to="App" class="back">A new access token and refresh token</li></ol>' },
      // Long Japanese phrases side by side (the table of a real board that stuck out of its card in a narrow pane).
      { id: 'phrases', title: 'RAG との違い', html: '<table><tr><th></th><th>RAG</th><th>Agentic Search</th></tr><tr><td>検索の回数</td><td>最初に1回</td><td>必要なだけ何度も</td></tr><tr><td>探し方</td><td>埋め込みの近さ</td><td>検索語と道具を自分で選ぶ</td></tr><tr><td>事前準備</td><td>索引を作って更新し続ける</td><td>なし（今の状態を直接見る）</td></tr><tr><td>得意</td><td>言い換え、曖昧な質問</td><td>正確な名前、何段もたどる調査</td></tr><tr><td>弱み</td><td>古い索引、取りこぼし</td><td>時間とトークンがかかる</td></tr></table>' },
      { id: 'table', title: 'The two tokens', html: '<table><tr><th></th><th>Access token</th><th>Refresh token</th></tr><tr><td>Lives</td><td>Minutes</td><td>Days or weeks</td></tr><tr><td>Sent to</td><td>Every API call</td><td>Only the auth server</td></tr><tr><td>If stolen</td><td>Useful until it expires</td><td>Useful until it is revoked</td></tr></table>' },
    ],
  },
  groups: {
    title: 'Where to keep state',
    layout: 'groups',
    cards: [
      { id: 'q', title: 'The question', color: 'yellow', html: '<p>Which store for the new settings screen?</p>' },
      { id: 'p1', group: 'Pinia', title: 'Good', color: 'green', html: '<ul><li>Devtools</li><li>Typed</li></ul>' },
      { id: 'p2', group: 'Pinia', title: 'Costs', color: 'pink', html: '<p>A dependency and a new pattern.</p>' },
      { id: 'c1', group: 'Composables', title: 'Good', color: 'green', html: '<ul><li>No dependency</li><li>Already used</li></ul>' },
      { id: 'c2', group: 'Composables', title: 'Costs', color: 'pink', html: '<p>Shared state by hand.</p>' },
      { id: 'v1', group: 'Vuex', title: 'Costs', color: 'pink', html: '<p>In maintenance mode.</p>' },
    ],
  },
  lanes: {
    title: 'Signing in with OIDC',
    layout: 'lanes',
    cards: [
      { id: 'click', group: 'User', text: 'Clicks "Sign in"' },
      { id: 'redirect', group: 'App', text: 'Redirects to the IdP' },
      { id: 'login', group: 'IdP', text: 'Shows its sign-in page' },
      { id: 'enter', group: 'User', text: 'Enters password' },
      { id: 'code', group: 'IdP', text: 'Redirects back with a code' },
      { id: 'swap', group: 'App', text: 'Swaps the code for tokens' },
      { id: 'in', group: 'User', color: 'green', text: 'Is signed in' },
    ],
    links: [
      { from: 'click', to: 'redirect' },
      { from: 'redirect', to: 'login' },
      { from: 'login', to: 'enter' },
      { from: 'enter', to: 'code' },
      { from: 'code', to: 'swap', label: 'code' },
      { from: 'swap', to: 'in' },
    ],
  },
  grid: {
    title: 'git, the everyday part',
    layout: 'grid',
    cards: [
      { id: 'st', group: 'Look', title: 'status', html: '<p><code>git status</code> what changed</p>' },
      { id: 'lg', group: 'Look', title: 'log', html: '<p><code>git log --oneline</code> history, one line each</p>' },
      { id: 'df', group: 'Look', title: 'diff', html: '<p><code>git diff</code> changes not staged yet</p>' },
      { id: 'ad', group: 'Save', title: 'add', html: '<p><code>git add -p</code> stage piece by piece</p>' },
      { id: 'cm', group: 'Save', title: 'commit', html: '<p><code>git commit</code> record what is staged</p>' },
      { id: 'sw', group: 'Branches', title: 'switch', html: '<p><code>git switch -c name</code> a new branch</p>' },
      { id: 'mg', group: 'Branches', title: 'merge', html: '<p><code>git merge name</code> bring it in</p>' },
      { id: 'rb', group: 'Branches', title: 'rebase', html: '<p><code>git rebase main</code> replay on top of main, one commit after another</p>' },
    ],
  },
  mindmap: {
    title: 'Releasing 2.0',
    layout: 'mindmap',
    cards: [
      { id: 'root', title: 'Release 2.0' },
      { id: 'scope', title: 'Scope', color: 'blue', text: 'What ships' },
      { id: 'tabs', text: 'Preview tabs' },
      { id: 'board', text: 'Whiteboards' },
      { id: 'risk', title: 'Risks', color: 'pink', text: 'What could go wrong' },
      { id: 'mig', text: 'Settings migration' },
      { id: 'docs', title: 'Docs', text: 'README, changelog' },
      { id: 'when', title: 'When', color: 'purple', text: 'Freeze on the 1st' },
      { id: 'qa', text: 'A week of QA' },
    ],
    links: [
      { from: 'scope', to: 'tabs' },
      { from: 'scope', to: 'board' },
      { from: 'risk', to: 'mig' },
      { from: 'when', to: 'qa' },
    ],
  },
  timeline: {
    title: 'How the app grew',
    layout: 'timeline',
    cards: [
      { id: 'a', when: 'Jan', title: 'First pane', text: 'One agent, one terminal' },
      { id: 'b', when: 'Mar', title: 'Spaces', text: 'A space for each project' },
      { id: 'c', when: 'Jun', title: 'Preview', text: 'Pages beside the conversation' },
      { id: 'd', when: 'Sep', title: 'Whiteboards', text: 'Boards the agent draws' },
      { id: 'e', when: 'Nov', title: 'Layouts', color: 'green', text: 'More ways to lay a board out' },
    ],
  },
}

export default async ({ send, main, wait, assert, dir, cwd }) => {
  mkdirSync(join(cwd, 'boards'), { recursive: true })
  const inPage = (code) => main(({ webContents }, c) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').executeJavaScript(c), code)
  const capture = async (name) => {
    const png = await main(async ({ webContents }) => (await webContents.getAllWebContents().find((w) => w.getType() === 'webview').capturePage()).toPNG().toString('base64'))
    writeFileSync(join(dir, `${name}.png`), Buffer.from(png, 'base64'))
    console.log('    ' + join(dir, `${name}.png`))
  }
  const show = async (board, slug) => {
    const file = join(cwd, 'boards', `${slug}.html`)
    writeFileSync(file, boardHtml(board, `p2/${slug}`))
    await send({ ev: 'preview', url: file, width: null })
    await wait(1200)
  }
  // Every board: nothing on anything, no label on a card, no arrow behind one, no text squeezed or cut off.
  const measured = async (name) => {
    const f = await inPage(BOARD_CHECK)
    assert(f.measured, `${name}: the board was measured`)
    assert(!f.overlaps.length, `${name}: no card is on another (${JSON.stringify(f.overlaps)})`)
    assert(!f.covered.length && !f.behind.length, `${name}: arrows and labels are clear (${JSON.stringify([f.covered, f.behind])})`)
    assert(!f.squeezed.length && !f.cut.length, `${name}: nothing squeezed or cut off (${JSON.stringify([f.squeezed, f.cut])})`)
  }
  // Where things are, in the board's own units (as placed, before zooming).
  const layout = (code) => inPage(`(() => {
    const at = (id) => { const v = cards.get(id); return { l: v.x, t: v.y, r: v.x + v.el.offsetWidth, b: v.y + v.el.offsetHeight, w: v.el.offsetWidth, h: v.el.offsetHeight } }
    const marked = (kind) => [...document.querySelectorAll('#marks .mark.' + kind)].map((m) => ({ l: m.offsetLeft, t: m.offsetTop, r: m.offsetLeft + m.offsetWidth, b: m.offsetTop + m.offsetHeight, text: m.textContent }))
    return (${code})()
  })()`)

  await show(BOARDS.doc, 'doc')
  await measured('doc')
  const docAt = await layout(`() => ({ cards: ['point', 'why', 'steps', 'risk', 'seq', 'table'].map(at), zoom, pane: innerWidth,
    seq: (() => { const s = cards.get('seq').el.querySelector('svg.seq'); return { drawn: s.getBoundingClientRect().width, natural: +s.getAttribute('width') } })(),
    line: cards.get('why').el.querySelector('p').offsetWidth })`)
  const doc = docAt.cards
  assert(doc.every((c) => c.l === doc[0].l && c.w === doc[0].w) && doc.every((c, i) => !i || c.t > doc[i - 1].b), 'doc: one column of cards as wide as each other, in order')
  // A note is read at full size: the column keeps to the pane (a comfortable width when the pane has room for it),
  // and a diagram wider than that is drawn smaller in its card.
  assert(docAt.zoom === 1 && doc[0].w <= docAt.pane - 80, `doc: the column fits the pane at full size (${doc[0].w}px in ${docAt.pane}px, ${docAt.zoom})`)
  assert(doc[0].w >= Math.min(560, docAt.pane - 80), `doc: as wide as the pane allows, up to a comfortable width (${doc[0].w}px)`)
  assert(docAt.seq.natural < doc[0].w - 32 || docAt.seq.drawn < docAt.seq.natural, `doc: a wide diagram is drawn smaller in its card (${docAt.seq.drawn} of ${docAt.seq.natural})`)
  assert(docAt.line > 360 || doc[0].w < 440, `doc: lines run longer in a wide card (${docAt.line}px)`)
  // In every look (each has its own padding and type), every table stays inside its card.
  for (const look of ['note', 'ink', 'draft']) {
    const out = await inPage(`(async () => {
      while (document.documentElement.dataset.theme !== '${look}') $('theme').click()
      await new Promise((r) => setTimeout(r, 200))
      return [...document.querySelectorAll('.card table')].filter((t) => t.offsetWidth > t.closest('.body').clientWidth + 1).map((t) => t.closest('.card').dataset.id + ' ' + t.offsetWidth + '>' + t.closest('.body').clientWidth)
    })()`)
    assert(!out.length, `doc (${look}): tables stay inside their cards (${out})`)
  }
  await inPage(`(() => { while (document.documentElement.dataset.theme !== 'note') $('theme').click() })()`)
  await capture('doc')

  await show(BOARDS.groups, 'groups')
  await measured('groups')
  const groups = await layout(`() => ({ panels: marked('panel'), heads: marked('head').map((h) => h.text), cards: Object.fromEntries(['q', 'p1', 'p2', 'c1', 'c2', 'v1'].map((id) => [id, at(id)])) })`)
  assert(JSON.stringify(groups.heads) === '["Pinia","Composables","Vuex"]', `groups: a heading for each group in order (${groups.heads})`)
  const within = (c, p) => c.l >= p.l && c.r <= p.r && c.t >= p.t && c.b <= p.b
  assert(['p1', 'p2'].every((id) => within(groups.cards[id], groups.panels[0])) && ['c1', 'c2'].every((id) => within(groups.cards[id], groups.panels[1])) && within(groups.cards.v1, groups.panels[2]), 'groups: each card in its column')
  assert(groups.cards.q.b < Math.min(...groups.panels.map((p) => p.t)), 'groups: a card in no group leads, above the columns')
  await capture('groups')

  await show(BOARDS.lanes, 'lanes')
  await measured('lanes')
  const lanes = await layout(`() => ({ lanes: marked('lane'), down: !!document.querySelector('.mark.lane.down'), labelled: document.querySelectorAll('.mark.lane > b').length === 3, cards: ['click', 'redirect', 'login', 'enter', 'code', 'swap', 'in'].map(at), arrows: document.querySelectorAll('#links g').length, zoom: zoom, pane: innerWidth })`)
  assert(lanes.lanes.map((l) => l.text).join() === 'User,App,IdP' && lanes.labelled, `lanes: a lane for each group (${lanes.lanes.map((l) => l.text)})`)
  const laneOf = [0, 1, 2, 0, 2, 1, 0]
  assert(lanes.cards.every((c, i) => within(c, lanes.lanes[laneOf[i]])), 'lanes: each card in its lane')
  // Across when they fit the pane, else side by side with the steps going down: either way readable.
  assert(lanes.cards.every((c, i) => !i || (lanes.down ? c.t > lanes.cards[i - 1].b : c.l > lanes.cards[i - 1].r)), `lanes: each step after the one before (${lanes.down ? 'down' : 'across'})`)
  assert(lanes.zoom >= 0.7, `lanes: shown at a readable size (${lanes.zoom} in a pane ${lanes.pane}px wide)`)
  assert(lanes.arrows === 6, `lanes: the arrows are drawn (${lanes.arrows})`)
  await capture('lanes')

  await show(BOARDS.grid, 'grid')
  await measured('grid')
  const grid = await layout(`() => ({ heads: marked('head').map((h) => h.text), cards: ['st', 'lg', 'df', 'ad', 'cm', 'sw', 'mg', 'rb'].map(at) })`)
  assert(grid.heads.join() === 'Look,Save,Branches', `grid: a heading for each section (${grid.heads})`)
  assert(grid.cards.every((c) => c.w === grid.cards[0].w), 'grid: tiles of one width')
  const rows = Object.values(Object.groupBy(grid.cards, (c) => c.t))
  assert(rows.every((r) => r.every((c) => c.h === r[0].h)), 'grid: tiles in a row are one height')
  await capture('grid')

  await show(BOARDS.mindmap, 'mindmap')
  await measured('mindmap')
  const mind = await layout(`() => ({ zoom, outline: !!document.querySelector('#ties path.branch[d*="Q"]'), root: at('root'), isRoot: cards.get('root').el.classList.contains('root'), cards: Object.fromEntries([...cards.keys()].map((id) => [id, at(id)])),
    branches: document.querySelectorAll('#ties path.branch').length, deep: document.querySelectorAll('#ties path.branch.deep').length, arrows: document.querySelectorAll('#links g').length })`)
  // (an outline draws a line down from each card that others hang from besides each card's branch)
  assert(mind.isRoot && mind.branches === 8 + (mind.outline ? 4 : 0) && mind.arrows === 0, `mindmap: a branch to every card, no arrows (${mind.branches}, ${mind.arrows})`)
  assert(mind.zoom >= 0.7, `mindmap: shown at a readable size (${mind.zoom})`)
  const hangs = [['scope', 'tabs'], ['scope', 'board'], ['risk', 'mig'], ['when', 'qa'], ...['scope', 'risk', 'docs', 'when'].map((c) => ['root', c])]
  if (mind.outline) {
    // An outline: each card under the one it hangs from, further in.
    assert(hangs.every(([p, c]) => mind.cards[c].l > mind.cards[p].l && mind.cards[c].t > mind.cards[p].b), 'mindmap: an outline, each card under and in from the card it hangs from')
  } else {
    // Round the middle: the branches to its sides (both, when the pane has room), each card further out than the one it hangs from.
    const sideOf = (id) => (mind.cards[id].l >= mind.root.r ? 'right' : mind.cards[id].r <= mind.root.l ? 'left' : 'over')
    const sides = ['scope', 'risk', 'docs', 'when'].map(sideOf)
    assert(sides.includes('right') && !sides.includes('over'), `mindmap: branches beside the middle (${sides})`)
    assert(hangs.slice(0, 4).every(([p, c]) => sideOf(p) === sideOf(c) && (sideOf(p) === 'right' ? mind.cards[c].l > mind.cards[p].r : mind.cards[c].r < mind.cards[p].l)), 'mindmap: a card hangs further out than the card it hangs from')
  }
  // Dragging a card takes its branch along.
  const before = await inPage(`[...document.querySelectorAll('#ties path.branch')].map((p) => p.getAttribute('d')).join()`)
  await inPage(`(() => { const v = cards.get('tabs'); v.x += 60; v.y += 30; v.el.style.left = v.x + 'px'; v.el.style.top = v.y + 'px'; drawLinks() })()`)
  const after = await inPage(`[...document.querySelectorAll('#ties path.branch')].map((p) => p.getAttribute('d')).join()`)
  assert(before !== after, 'mindmap: a branch follows its card')
  await inPage(`$('reset').click()`)
  await capture('mindmap')

  // Five events: down the side in a narrow pane, across a wide one.
  await show(BOARDS.timeline, 'timeline')
  await measured('timeline')
  const line = await layout(`() => ({ dots: marked('dot'), whens: marked('when').map((w) => w.text), axis: marked('axis')[0], ties: document.querySelectorAll('#ties path:not(.branch)').length, width: innerWidth })`)
  assert(line.whens.join() === 'Jan,Mar,Jun,Sep,Nov', `timeline: the dates on the axis, in order (${line.whens})`)
  assert(line.ties === 5 && line.dots.length === 5, 'timeline: a dot and a tie for each card')
  const across = line.axis.r - line.axis.l > line.axis.b - line.axis.t
  const key = across ? 'l' : 't'
  assert(line.dots.every((d, i) => !i || d[key] > line.dots[i - 1][key]), `timeline: dots in time order along the axis (${across ? 'across' : 'down'})`)
  await capture('timeline')
  // Three events fit across even a narrow pane.
  await show({ ...BOARDS.timeline, title: 'Three releases', cards: BOARDS.timeline.cards.slice(0, 3) }, 'timeline-short')
  await measured('timeline, three events')
  const short = await layout(`() => ({ axis: marked('axis')[0], dots: marked('dot'), cards: ['a', 'b', 'c'].map(at) })`)
  assert(short.axis.r - short.axis.l > short.axis.b - short.axis.t, 'timeline: a few events run across')
  assert(short.cards[0].b <= short.axis.t && short.cards[1].t >= short.axis.b && short.cards[2].b <= short.axis.t, 'timeline: above and below the axis in turn')
  await capture('timeline-short')
}
