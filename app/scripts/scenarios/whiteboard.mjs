// The whiteboard an agent draws (the `whiteboard` tool) shown in the preview beside it: cards of HTML with arrows
// between them, a card dragged by its title stays where it was put when the board is drawn again.
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const { boardHtml } = await import('../../../bridge/src/board.ts')

/** A board like an agent would draw to explain a sign-in flow: a mock-up, a diagram, notes, arrows. */
const board = (extra = '') => ({
  title: 'Sign-in flow',
  cards: [
    {
      id: 'screen',
      title: 'Sign-in screen',
      color: 'white',
      w: 300,
      html: `<div style="border:1px solid #ccd;border-radius:8px;padding:14px;background:#fafbff">
        <div style="font-weight:700;margin-bottom:8px">Sign in</div>
        <div style="border:1px solid #ccd;border-radius:5px;padding:5px 8px;color:#889;margin-bottom:6px">Email</div>
        <div style="border:1px solid #ccd;border-radius:5px;padding:5px 8px;color:#889;margin-bottom:10px">Password</div>
        <div style="background:#3a63d8;color:#fff;border-radius:999px;text-align:center;padding:6px">Sign in</div></div>`,
    },
    {
      id: 'check',
      title: 'Server checks',
      color: 'blue',
      html: '<table><tr><th>チェック</th><th>内容</th><th>承認</th></tr><tr><td>email</td><td>登録されているメールアドレスかどうかを確かめる</td><td>不要</td></tr><tr><td>lock</td><td>ロックされていない</td><td><span class="chip warn">要る</span></td></tr></table>',
    },
    {
      id: 'states',
      title: 'States',
      color: 'green',
      html: `<svg viewBox="0 0 260 90" width="260"><rect x="5" y="30" width="70" height="30" rx="6" fill="#fff" stroke="#556"/><text x="40" y="50" text-anchor="middle" font-size="12">Idle</text>
        <rect x="95" y="30" width="70" height="30" rx="6" fill="#fff" stroke="#556"/><text x="130" y="50" text-anchor="middle" font-size="12">Sending</text>
        <rect x="185" y="30" width="70" height="30" rx="6" fill="#fff" stroke="#556"/><text x="220" y="50" text-anchor="middle" font-size="12">Done</text>
        <path d="M75 45H95M165 45H185" stroke="#556"/></svg>`,
    },
    {
      id: 'talk',
      title: 'Who tells whom',
      html: '<ol class="seq" data-actors="Browser|App|IdP"><li data-from="Browser" data-to="App">Sign in</li><li data-from="App" data-to="IdP">Exchange the code</li><li data-from="IdP" data-to="App" class="back">ID token</li><li data-at="App">Verify it</li></ol><div class="parts"><span>Header</span><span>Payload</span><span>Signature</span></div>',
    },
    { id: 'todo', title: 'Open questions', color: 'yellow', text: `Lock after how many tries?\nShow "forgot password" link?${extra}` },
  ],
  links: [
    { from: 'screen', to: 'check', label: 'submit' },
    { from: 'check', to: 'states', label: 'result' },
  ],
})

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

export default async ({ page, send, main, wait, assert, dir, cwd }) => {
  const file = join(cwd, 'boards', 'sign-in-flow.html')
  mkdirSync(join(cwd, 'boards'), { recursive: true })
  const draw = async (extra) => {
    writeFileSync(file, boardHtml(board(extra), 'p2/sign-in-flow'))
    // As the tool does: a preview event with the file.
    await send({ ev: 'preview', url: file, width: null })
    await wait(1200)
  }
  const inPage = (code) => main(({ webContents }, c) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').executeJavaScript(c), code)
  const capture = async (name) => {
    const png = await main(async ({ webContents }) => (await webContents.getAllWebContents().find((w) => w.getType() === 'webview').capturePage()).toPNG().toString('base64'))
    writeFileSync(join(dir, `${name}.png`), Buffer.from(png, 'base64'))
    console.log('    ' + join(dir, `${name}.png`))
  }

  await draw('')
  const drawn = await inPage(`({
    title: document.title,
    cards: [...document.querySelectorAll('.card')].map((c) => c.dataset.id),
    arrows: document.querySelectorAll('#links path[marker-end]').length,
    labels: [...document.querySelectorAll('#labels text')].map((t) => t.textContent),
    svg: !!document.querySelector('.card svg rect'),
    pills: document.querySelectorAll('#labels rect').length,
    seq: { actors: [...document.querySelectorAll('svg.seq .actor text')].map((t) => t.textContent), messages: document.querySelectorAll('svg.seq .msg').length, notes: document.querySelectorAll('svg.seq .self').length, numbers: [...document.querySelectorAll('svg.seq text.n')].map((t) => t.textContent), list: document.querySelectorAll('ol.seq').length },
    // A short cell (a value) stays on one line however narrow its column would like to be.
    shortCell: (() => { const td = [...document.querySelectorAll('td')].find((t) => t.textContent === '不要'); return td.getBoundingClientRect().height / parseFloat(getComputedStyle(td).lineHeight) })(),
    heading: (() => { const th = [...document.querySelectorAll('th')].at(-1); return th.getBoundingClientRect().height / parseFloat(getComputedStyle(th).lineHeight) })(),
    // Each label sits clear of every card.
    labelsClear: [...document.querySelectorAll('#labels rect')].every((r) => { const a = r.getBoundingClientRect(); return [...document.querySelectorAll('.card')].every((c) => { const b = c.getBoundingClientRect(); return !(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) }) }),
    chip: getComputedStyle(document.querySelector('.chip.warn')).borderRadius,
    overlap: (() => {
      const r = [...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect())
      return r.some((a, i) => r.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom))
    })(),
  })`)
  assert.equal(drawn.title, 'Sign-in flow')
  assert.deepEqual(drawn.cards, ['screen', 'check', 'states', 'talk', 'todo'])
  assert.deepEqual(drawn.seq, { actors: ['Browser', 'App', 'IdP'], messages: 3, notes: 1, numbers: ['1', '2', '3', '4'], list: 0 }, 'ol.seq がシーケンス図になる（注記にも番号がつく）')
  assert.equal(drawn.arrows, 2)
  assert.deepEqual(drawn.labels, ['submit', 'result'])
  assert.ok(drawn.svg, 'カードの中の SVG の図が描かれる')
  assert.equal(drawn.pills, 2, 'ラベルには背景がつく')
  assert.ok(drawn.labelsClear, 'ラベルはカードに重ならない')
  assert.ok(drawn.shortCell < 2.2 && drawn.heading < 2.2, `短いセルと見出しは折り返さない（${drawn.shortCell.toFixed(1)} 行分）`)
  assert.notEqual(drawn.chip, '0px', '部品のクラス（chip）が効く')
  assert.ok(!drawn.overlap, '自動で並べたカードは重ならない')
  await capture('board')

  // A board with many cards, one fanning out to five: it stays readable (never shrunk to fit), keeps to the pane's
  // width and runs downwards; no card overlaps another, and no label sits on a card or on another label.
  const many = {
    title: 'Many cards',
    cards: Array.from({ length: 13 }, (_, i) => ({ id: `c${i}`, title: `Card ${i}`, color: ['white', 'blue', 'yellow'][i % 3], html: `<p>${'Some text that explains this card. '.repeat(1 + (i % 3))}</p><table><tr><th>Key</th><th>Value</th></tr><tr><td>k${i}</td><td>v</td></tr></table>` })),
    links: [...[1, 2, 3, 4, 5].map((n) => ({ from: 'c0', to: `c${n}`, label: `to ${n}` })), ...[6, 7, 8].map((n) => ({ from: 'c2', to: `c${n}`, label: `then ${n}` })), { from: 'c6', to: 'c9', label: 'next' }, { from: 'c1', to: 'c9', label: 'skips a row' }, { from: 'c9', to: 'c10', label: 'last' }],
  }
  const manyFile = join(cwd, 'boards', 'many.html')
  writeFileSync(manyFile, boardHtml(many, 'p2/many'))
  await send({ ev: 'preview', url: manyFile, width: null })
  await wait(1200)
  const big = await inPage(`(() => {
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    const cards = [...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect())
    const pills = [...document.querySelectorAll('#labels rect')].map((r) => r.getBoundingClientRect())
    return {
      zoom: parseInt(document.getElementById('zoom').textContent),
      cardsOverlap: cards.filter((a, i) => cards.some((b, j) => i < j && hit(a, b))).length,
      arrows: document.querySelectorAll('#links g path').length,
      // Arrows drawn whole never pass behind a card.
      behind: [...document.querySelectorAll('#links g path')].filter((p) => { const n = p.getTotalLength(); if (n < 60) return false; return [0.2, 0.35, 0.5, 0.65, 0.8].some((t) => { const q = p.getPointAtLength(n * t), m = p.getScreenCTM(), x = q.x * m.a + m.e, y = q.y * m.d + m.f; return cards.some((c) => x > c.left + 2 && x < c.right - 2 && y > c.top + 2 && y < c.bottom - 2) }) }).length,
      labelsOnCards: pills.filter((p) => cards.some((c) => hit(p, c))).length,
      labelsOnLabels: pills.filter((a, i) => pills.some((b, j) => i < j && hit(a, b))).length,
      widthFits: Math.min(...cards.map((r) => r.left)) >= -1 && Math.max(...cards.map((r) => r.right)) <= innerWidth + 1,
      runsDown: Math.max(...cards.map((r) => r.bottom)) > innerHeight,
    }
  })()`)
  // Every arrow is one line from its card to the other (11 of them), led round the cards between, never behind one.
  assert.deepEqual({ ...big, zoom: big.zoom >= 70 }, { zoom: true, cardsOverlap: 0, arrows: 11, behind: 0, labelsOnCards: 0, labelsOnLabels: 0, widthFits: true, runsDown: true }, `カードが多くても読める（${JSON.stringify(big)}）`)
  await capture('board-many')
  // Cards an arrow joins sit in rows next to each other: c9 (from c6 and c1) comes right under the row of c6.
  const near = await inPage(`(() => {
    const top = (id) => Math.round(document.querySelector('[data-id="' + id + '"]').getBoundingClientRect().top)
    const tops = [...new Set([...document.querySelectorAll('.card')].map((c) => Math.round(c.getBoundingClientRect().top)))].sort((a, b) => a - b)
    return { c6: tops.indexOf(top('c6')), c9: tops.indexOf(top('c9')), c10: tops.indexOf(top('c10')) }
  })()`)
  assert.ok(near.c9 === near.c6 + 1 && near.c10 === near.c9 + 1, `つながったカードは隣の段に来る（${JSON.stringify(near)}）`)
  // A card no arrow touches is placed right under the card before it in the list, not at the bottom.
  const asideFile = join(cwd, 'boards', 'aside.html')
  writeFileSync(asideFile, boardHtml({ title: 'Aside', cards: [{ id: 'a', title: 'A', text: 'first' }, { id: 'note', title: 'Note on A', text: 'no arrow' }, { id: 'b', title: 'B', text: 'second' }, { id: 'c', title: 'C', text: 'third' }], links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] }, 'p2/aside'))
  await send({ ev: 'preview', url: asideFile, width: null })
  await wait(1200)
  const aside = await inPage(`(() => { const t = (id) => Math.round(document.querySelector('[data-id="' + id + '"]').getBoundingClientRect().top); return { a: t('a'), note: t('note'), b: t('b'), c: t('c'), arrows: document.querySelectorAll('#links g path').length } })()`)
  assert.ok(aside.note > aside.a && aside.note === aside.b && aside.c > aside.b && aside.arrows === 2, `矢印のないカードは前のカードのすぐ下に来る（${JSON.stringify(aside)}）`)
  await send({ ev: 'preview', url: file, width: null })
  await wait(1200)

  // The title is never cut: with a long one in a narrow pane the buttons go under it, and the cards start below both.
  const longFile = join(cwd, 'boards', 'long-title.html')
  writeFileSync(longFile, boardHtml({ ...board(''), title: 'とても長いタイトルのボード：サインインの流れと画面の状態、未決事項のまとめ' }, 'p2/long'))
  await send({ ev: 'preview', url: longFile, width: null })
  await wait(1200)
  const head = await inPage(`(() => {
    const h1 = document.querySelector('header h1'), tools = document.querySelector('header .tools')
    const a = h1.getBoundingClientRect(), b = tools.getBoundingClientRect()
    return { whole: h1.scrollWidth <= h1.clientWidth + 1, hint: !!document.querySelector('header .hint'), under: b.top >= a.bottom - 1, inside: b.right <= innerWidth && a.right <= innerWidth,
      clear: Math.min(...[...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect().top)) >= document.querySelector('header').getBoundingClientRect().bottom }
  })()`)
  assert.deepEqual(head, { whole: true, hint: false, under: true, inside: true, clear: true }, `タイトルは切れず、ボタンは下の行へ（${JSON.stringify(head)}）`)
  await capture('board-long-title')
  await send({ ev: 'preview', url: file, width: null })
  await wait(1200)

  // The look can be changed on the board; cards are arranged again for it and still do not overlap.
  const looks = []
  for (let i = 0; i < 3; i++) {
    await inPage(`document.getElementById('theme').click()`)
    await wait(200)
    looks.push(await inPage(`({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.body).backgroundColor, overlap: (() => {
      const r = [...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect())
      return r.some((a, i) => r.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom))
    })() })`))
    if (looks.at(-1).theme !== 'note') await capture('board-' + looks.at(-1).theme)
  }
  assert.deepEqual(looks.map((l) => l.theme), ['ink', 'draft', 'note'])
  assert.equal(new Set(looks.map((l) => l.bg)).size, 3, '見た目ごとに地の色が違う')
  assert.ok(looks.every((l) => !l.overlap), 'どの見た目でもカードは重ならない')

  // A card dragged by its title moves, and its arrow follows.
  const before = await inPage(`(() => { const c = document.querySelector('[data-id="todo"]'); return { x: c.offsetLeft, y: c.offsetTop } })()`)
  await inPage(`(() => {
    const h = document.querySelector('[data-id="todo"] h2'), v = document.getElementById('view')
    const r = h.getBoundingClientRect(), x = r.left + 20, y = r.top + 8
    const at = (type, dx) => new PointerEvent(type, { bubbles: true, clientX: x + dx, clientY: y + dx, pointerId: 1, buttons: 1 })
    h.dispatchEvent(at('pointerdown', 0)); v.dispatchEvent(at('pointermove', 80)); v.dispatchEvent(at('pointerup', 80))
  })()`)
  const after = await inPage(`(() => { const c = document.querySelector('[data-id="todo"]'); return { x: c.offsetLeft, y: c.offsetTop } })()`)
  assert.ok(after.x > before.x + 40 && after.y > before.y + 40, `見出しでドラッグすると動く (${JSON.stringify(before)} → ${JSON.stringify(after)})`)

  // Drawn again by the agent (a card's text changed): the dragged card stays where the user put it.
  await draw('\nAdd a captcha?')
  const kept = await inPage(`(() => { const c = document.querySelector('[data-id="todo"]'); return { x: c.offsetLeft, y: c.offsetTop, text: c.innerText } })()`)
  assert.match(kept.text, /Add a captcha\?/, '新しい内容になる')
  assert.deepEqual({ x: kept.x, y: kept.y }, after, '動かした位置は保たれる')
  await capture('board-redrawn')
  // Loaded while its pane has no room yet (a tab not shown, a pane still opening), then given room: the board is
  // arranged for the room it gets, never for the sliver — which once gave a size below nothing, cards tiny and mirrored.
  // The pane's own size, set on the element that holds the page (as a pane being laid out, or dragged narrower).
  const view = (size) => page.locator('.slot:visible webview').first().evaluate((el, v) => { el.style.cssText = v ? `position:absolute;left:0;top:0;right:auto;bottom:auto;width:${v.width}px;height:${v.height}px` : '' }, size)
  const state = () => inPage(`(() => {
    const cards = [...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect())
    return { width: innerWidth, zoom: document.getElementById('zoom').textContent, transform: document.getElementById('world').style.transform,
      inside: cards.every((r) => r.left >= -1 && r.right <= innerWidth + 1), biggest: Math.round(Math.max(...cards.map((r) => r.width))) }
  })()`)
  await view({ width: 30, height: 30 })
  await main(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').reload())
  await wait(1200)
  const cramped = await state()
  assert.ok(cramped.width < 160 && cramped.transform === '', `場所がない間は並べない（${JSON.stringify(cramped)}）`)
  await view(null)
  await wait(900)
  const roomy = await state()
  assert.ok(parseInt(roomy.zoom) >= 20 && !/scale\(-/.test(roomy.transform) && roomy.inside && roomy.biggest > 150, `場所ができたら、その大きさで並べる（${JSON.stringify(roomy)}）`)
  // The pane changes size: arranged again for it. Not once the user has moved the view themselves.
  await view({ width: 420, height: 700 })
  await wait(700)
  const narrow = await state()
  assert.ok(narrow.width === 420 && narrow.inside, `ペインの大きさが変わったら並べ直す（${JSON.stringify(narrow)}）`)
  await inPage(`document.getElementById('in').click()`)
  const mine = await state()
  await view({ width: 520, height: 700 })
  await wait(700)
  const kept2 = await state()
  assert.equal(kept2.transform, mine.transform, '自分で動かしたあとは、大きさが変わってもそのまま')
  await view(null)
}
