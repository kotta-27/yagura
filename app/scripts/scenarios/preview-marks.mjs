// Where an agent clicks, types and presses keys in the preview shows over the page as it does:
// a ripple on the spot clicked, the field outlined, the key named. Also on a page drawn smaller
// than its own size (a desktop width in a narrow pane), where the marks must still land on it.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const PAGE = `<!doctype html><meta name=viewport content="width=device-width"><title>Form</title>
<h1>Sign up</h1>
<p id="out">Not yet</p>
<button id="go" style="margin-left: 300px; padding: 14px 28px">Go</button>
<label>Name <input id="name"></label>`

export const files = { 'page.html': PAGE }

export const workspace = (cwd) => {
  // The second tab's preview is laid out for a desktop wider than the pane, so it is drawn smaller.
  const w = ws([{ name: 'demo', tabs: [['agent', 'web'], ['agent', 'web']] }], { folded: true }, cwd)
  const webs = Object.values(w.panes).filter((p) => p.type === 'web')
  for (const p of webs) p.url = `file://${cwd}/page.html`
  webs[1].viewport = { width: 1280 }
  return w
}

export default async ({ ws: w, page, send, main, wait, assert, shot, menu, dir }) => {
  const [agent, scaledAgent] = Object.values(w.panes).filter((p) => p.type === 'agent').map((p) => p.id)
  let seq = 0
  const act = (req, id = agent) => send({ ev: 'browser', id, reqId: `m${++seq}`, ...req })
  // The middle of an element of the page, in the window's pixels.
  const middleOf = (sel) =>
    page.evaluate(async (sel) => {
      const wv = [...document.querySelectorAll('webview')].find((x) => x.getBoundingClientRect().width > 0)
      const r = await wv.executeJavaScript(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, vw: innerWidth } })()`)
      const box = wv.getBoundingClientRect()
      const k = box.width / r.vw
      return { x: box.left + r.x * k, y: box.top + r.y * k }
    }, sel)
  const markAt = (sel) =>
    page.evaluate((sel) => {
      const b = document.querySelector(sel)?.getBoundingClientRect()
      return b ? { x: b.left, y: b.top } : null
    }, sel)
  const near = (a, b, label) => assert.ok(a && b && Math.abs(a.x - b.x) < 3 && Math.abs(a.y - b.y) < 3, `${label}: ${JSON.stringify(a)} / ${JSON.stringify(b)}`)

  await page.waitForFunction(() => document.querySelector('webview')?.getURL?.().endsWith('page.html'))
  await wait(800)

  // The cursor's tip, in the window's pixels (the arrow's tip is 3, 2 into its picture).
  const cursorTip = () =>
    page.evaluate(() => {
      const svg = document.querySelector('.agent-cursor.shown svg')?.getBoundingClientRect()
      return svg ? { x: svg.left + 3, y: svg.top + 2 } : null
    })

  await act({ action: 'click', selector: '#go' })
  await page.waitForSelector('.agent-cursor.shown', { timeout: 5000 })
  assert.equal(await page.locator('.marks .mark-click').count(), 0, '波紋はカーソルが着いてから')
  await shot('cursor-moving')
  await page.waitForSelector('.marks .mark-click', { state: 'attached', timeout: 5000 })
  near(await cursorTip(), await middleOf('#go'), '着いたときカーソルの先はボタンの真ん中')
  await wait(120)
  near(await markAt('.mark-click'), await middleOf('#go'), 'クリックの波紋がボタンの真ん中に出る')
  assert.ok(await page.locator('.mark-box.click').count(), 'クリックした要素が囲まれる')
  await shot('click')

  await act({ action: 'type', selector: '#name', text: 'Ada', submit: true })
  await page.waitForSelector('.mark-box.type', { timeout: 5000 })
  await shot('type')
  await page.waitForSelector('.mark-key', { timeout: 5000 })
  assert.equal(await page.locator('.mark-key').innerText(), 'Enter', 'submit で押した Enter が出る')
  await shot('press')

  // Typing: the cursor goes to the start of the field, not over the text.
  const field = await page.evaluate(() => document.querySelector('.mark-box.type')?.getBoundingClientRect().toJSON())
  const tip = await cursorTip()
  assert.ok(tip && field && tip.x > field.left && tip.x < field.left + 30 && Math.abs(tip.y - (field.top + field.height / 2)) < 3, `入力欄の左端に行く: ${JSON.stringify(tip)} ${JSON.stringify(field)}`)

  // They go away by themselves; so does the cursor, a little later.
  await wait(2000)
  assert.equal(await page.locator('.marks').count(), 0, 'しばらくすると消える')
  await page.waitForSelector('.agent-cursor:not(.shown)', { state: 'attached', timeout: 5000 })

  // A desktop width drawn to fit the pane: the page is smaller on screen than in its own pixels.
  menu('tab', 1)
  await wait(2500)
  const scale = await page.evaluate(async () => {
    const wv = [...document.querySelectorAll('webview')].find((x) => x.getBoundingClientRect().width > 0)
    return wv.getBoundingClientRect().width / (await wv.executeJavaScript('innerWidth'))
  })
  assert.ok(scale < 0.9, `縮小表示になっている: ${scale}`)
  await act({ action: 'click', selector: '#go' }, scaledAgent)
  await page.waitForSelector('.marks .mark-click', { state: 'attached', timeout: 5000 })
  await wait(120)
  near(await markAt('.mark-click'), await middleOf('#go'), '縮小表示でも波紋がボタンの上に出る')
  // Playwright's screenshot draws the page unscaled; the window's own capture shows it as it is.
  const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(join(dir, 'click-scaled.png'), Buffer.from(png, 'base64'))
  console.log(`    ${join(dir, 'click-scaled.png')}`)
}
