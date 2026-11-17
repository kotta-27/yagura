// The whiteboard's charts and the other parts drawn by its script (line, column and share charts, sparklines, a heat map,
// a schedule, a 2×2): each is drawn from what the card's HTML says, in every look, and the sample board of all parts is shot.
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const { boardHtml } = await import('../../../bridge/src/board.ts')
const { BOARD_PARTS, partsBoard } = await import('../../../bridge/src/board-parts.ts')

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

const part = (name) => BOARD_PARTS.find((p) => p.name === name).html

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

  // A board an agent might draw about sign-ups, with every chart.
  await show(
    {
      title: 'Sign-ups this summer',
      cards: [
        { id: 'trend', title: 'Sign-ups by month', color: 'blue', html: part('line chart') },
        { id: 'one', title: 'One series', color: 'blue', html: '<table class="chart line"><tr><th>Week</th><th>Median load</th></tr><tr><td>W1</td><td>2.1s</td></tr><tr><td>W2</td><td>1.9s</td></tr><tr><td>W3</td><td>1.6s</td></tr><tr><td>W4</td><td>1.2s</td></tr></table>' },
        { id: 'plans', title: 'Accounts by plan', color: 'white', html: part('column chart') },
        { id: 'loss', title: 'Change by plan', color: 'white', html: '<table class="chart column"><tr><th>Plan</th><th>Change</th></tr><tr><td>Free</td><td>-60</td></tr><tr><td>Team</td><td>140</td></tr><tr><td>Business</td><td>65</td></tr></table>' },
        { id: 'from', title: 'Where visits come from', color: 'white', html: part('share chart') },
        { id: 'numbers', title: 'This month', color: 'green', html: part('sparkline') },
        { id: 'when', title: 'When people sign up', color: 'white', html: part('heatmap') },
        { id: 'plan', title: 'Plan', color: 'purple', html: part('gantt') },
        { id: 'next', title: 'What to do next', color: 'yellow', html: part('quadrant') },
        { id: 'many', title: 'Too many series', color: 'gray', html: '<table class="chart line"><tr><th>x</th><th>a</th><th>b</th><th>c</th><th>d</th><th>e</th></tr><tr><td>1</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr></table>' },
      ],
    },
    'charts',
  )
  const drawn = await inPage(`(() => {
    const card = (id) => document.querySelector('[data-id="' + id + '"]')
    const box = (el) => el.getBoundingClientRect()
    const inside = (id) => { const c = box(card(id)); return [...card(id).querySelectorAll('svg *, .gantt *, .quadrant > *')].filter((e) => e.getBoundingClientRect().width).every((e) => { const r = box(e); return r.left >= c.left - 1 && r.right <= c.right + 1 }) }
    return {
      lines: card('trend').querySelectorAll('svg.chart.line path.series').length,
      legend: [...card('trend').querySelectorAll('.legend > *')].map((s) => s.textContent),
      wash: card('one').querySelectorAll('path.wash').length,
      oneLegend: card('one').querySelectorAll('.legend').length,
      unit: [...card('one').querySelectorAll('text')].some((t) => /^[0-9.]+s$/.test(t.textContent)),
      columns: card('plans').querySelectorAll('svg.chart.column path.bar').length,
      below: (() => { const bar = card('loss').querySelector('path.bar'), zero = card('loss').querySelector('line.base'); return box(bar).top >= box(zero).top - 1 })(),
      parts: card('from').querySelectorAll('svg.chart.share .bar').length,
      shares: [...card('from').querySelectorAll('text.in')].map((t) => t.textContent),
      sparks: card('numbers').querySelectorAll('.spark polyline').length,
      hot: card('when').querySelectorAll('td.hot').length,
      gantt: [...card('plan').querySelectorAll('.gantt i')].map((i) => i.title),
      quadrant: [...card('next').querySelectorAll('.quadrant > span')].map((s) => { const q = box(card('next').querySelector('.quadrant')), d = box(s); return Math.round(((d.left + d.width / 2 - q.left) / q.width) * 100) }),
      // The x axis's name is under the 2×2 and inside its card.
      axis: (() => { const q = card('next').querySelector('.quadrant'); return q.offsetParent === card('next') && q.offsetTop + q.offsetHeight + 30 + 16 <= card('next').offsetHeight + 1 })(),
      tooMany: !!card('many').querySelector('table.chart'),
      tips: document.querySelectorAll('svg.chart title').length > 10,
      inside: ['trend', 'plans', 'from', 'plan', 'next'].filter((id) => !inside(id)),
      overlap: (() => { const r = [...document.querySelectorAll('.card')].map(box); return r.some((a, i) => r.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)) })(),
    }
  })()`)
  assert.equal(drawn.lines, 2, '折れ線は系列ごとに 1 本')
  assert.deepEqual(drawn.legend, ['Signups', 'Cancels'], '2 系列以上なら凡例')
  assert.ok(drawn.wash === 1 && drawn.oneLegend === 0, '1 系列なら凡例なしで、線の下に薄い面')
  assert.ok(drawn.unit, '軸の目盛りは値と同じ単位で書く')
  assert.equal(drawn.columns, 6, '縦棒は分類 × 系列')
  assert.ok(drawn.below, '負の値は 0 の線から下へ伸びる')
  assert.equal(drawn.parts, 4)
  assert.deepEqual(drawn.shares, ['48%', '31%', '18%'], '収まる部分には割合を書く（収まらない Other は凡例へ）')
  assert.equal(drawn.sparks, 2)
  assert.ok(drawn.hot >= 2, 'ヒートマップの大きい値は濃い')
  assert.deepEqual(drawn.gantt, ['Design: Apr–May', 'Build: May–Jun', 'Beta: Jul'], 'ガントは番号でも名前でも期間を指せる')
  assert.ok(drawn.quadrant[0] < 40 && drawn.quadrant[1] > 60, `2×2 の点は --x の位置（${drawn.quadrant}）`)
  assert.ok(drawn.axis, '2×2 の軸の名前はカードの中')
  assert.ok(drawn.tooMany, '系列が多すぎる表は表のまま')
  assert.ok(drawn.tips, '印にはホバーで値が出る')
  assert.deepEqual(drawn.inside, [], 'グラフはカードからはみ出さない')
  assert.ok(!drawn.overlap, 'カードは重ならない')
  // The board runs down past the pane: a shot a screenful, scrolled as a wheel does.
  const shots = async (name) => {
    const screens = await inPage(`Math.ceil(Math.max(...[...document.querySelectorAll('.card')].map((c) => c.getBoundingClientRect().bottom)) / (innerHeight * 0.85))`)
    for (let i = 0; i < Math.min(screens, 6); i++) {
      await capture(`${name}-${i + 1}`)
      await inPage(`document.getElementById('view').dispatchEvent(new WheelEvent('wheel', { deltaY: innerHeight * 0.85, bubbles: true, cancelable: true }))`)
      await wait(150)
    }
  }
  await shots('board-charts')
  for (const theme of ['ink', 'draft']) {
    await inPage(`document.getElementById('theme').click()`)
    await wait(300)
    await shots('board-charts-' + theme)
  }
  await inPage(`document.getElementById('theme').click()`)

  // The sample board of every part (what whiteboard_parts shows).
  await show(partsBoard(), 'parts')
  await shots('board-parts')
}
