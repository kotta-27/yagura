// Measures boards already drawn (the *.html in a folder): how big each shows, whether cards or labels overlap,
// whether it keeps to the pane's width. For judging what agents draw; run by name with the folder in BOARDS.
//   BOARDS=~/.yagura/boards/eval npm run check -- board-measure
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

// What the whiteboard tool tells the agent about each, as it would right after drawing it.
const { BOARD_CHECK, boardReport } = await import('../../../bridge/src/board-check.ts')

export const manual = true
export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

const MEASURE = `(() => {
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  const cards = [...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect())
  const pills = [...document.querySelectorAll('#labels rect')].map((r) => r.getBoundingClientRect())
  const right = Math.max(...cards.map((r) => r.right)), left = Math.min(...cards.map((r) => r.left)), bottom = Math.max(...cards.map((r) => r.bottom))
  return {
    zoom: document.getElementById('zoom').textContent,
    cards: cards.length,
    cardsOverlap: cards.filter((a, i) => cards.some((b, j) => i < j && hit(a, b))).length,
    labels: pills.length,
    arrows: document.querySelectorAll('#links g path').length,
    // Arrows drawn whole that pass behind a card (there should be none: those become jump labels).
    behind: [...document.querySelectorAll('#links g path')].filter((p) => { const n = p.getTotalLength(); if (n < 60) return false; return [0.2, 0.35, 0.5, 0.65, 0.8].some((t) => { const q = p.getPointAtLength(n * t), m = p.getScreenCTM(), x = q.x * m.a + m.e, y = q.y * m.d + m.f; return cards.some((c) => x > c.left + 2 && x < c.right - 2 && y > c.top + 2 && y < c.bottom - 2) }) }).length,
    labelsOnCards: pills.filter((p) => cards.some((c) => hit(p, c))).length,
    labelsOnLabels: pills.filter((a, i) => pills.some((b, j) => i < j && hit(a, b))).length,
    widthFits: left >= -1 && right <= innerWidth + 1,
    screensTall: +(bottom / innerHeight).toFixed(1),
    seqOutside: [...document.querySelectorAll('svg.seq')].filter((s) => { const b = s.getBoundingClientRect(); return [...s.querySelectorAll('rect')].some((r) => { const q = r.getBoundingClientRect(); return q.left < b.left - 1 || q.right > b.right + 1 }) }).length,
    seqNumbers: [...document.querySelectorAll('svg.seq')].map((s) => [...s.querySelectorAll('text.n')].map((t) => t.textContent).join('')).join(' / '),
  }
})()`

export default async ({ send, main, wait, dir }) => {
  const from = (process.env.BOARDS ?? '').replace(/^~/, process.env.HOME)
  const files = readdirSync(from).filter((f) => f.endsWith('.html')).sort()
  const inPage = (code) => main(({ webContents }, c) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').executeJavaScript(c), code)
  for (const f of files) {
    await send({ ev: 'preview', url: join(from, f), width: null })
    await wait(1500)
    const m = await inPage(MEASURE)
    console.log(`    ${f.padEnd(18)} ${JSON.stringify(m)}`)
    const told = boardReport(await inPage(BOARD_CHECK))
    console.log(told.split('\n').map((l) => `      ${l}`).join('\n'))
    const png = await main(async ({ webContents }) => (await webContents.getAllWebContents().find((w) => w.getType() === 'webview').capturePage()).toPNG().toString('base64'))
    writeFileSync(join(dir, f.replace('.html', '.png')), Buffer.from(png, 'base64'))
  }
}
