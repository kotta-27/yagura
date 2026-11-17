// Selecting an area of a preview (⇧⌘S): the outline that follows the pointer sits on the element under it,
// and the picture cut is that element, at any window zoom (⌘+ / ⌘-) and with a screen size drawn to fit.
// Chromium keeps a zoom per host: a page from the window's own host (file://) zooms along with the window,
// one from elsewhere (a dev server) does not. Both are tried.
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

// A box at a known place in the page, 200×150 CSS px at (100, 120).
const PAGE = `<!doctype html><style>html,body{margin:0;background:#fff}
#target{position:absolute;left:100px;top:120px;width:200px;height:150px;background:#2f7bd6}</style><div id="target"></div>`

export const files = { 'box/index.html': PAGE }

export const workspace = (cwd) => {
  const w = ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)
  for (const p of Object.values(w.panes)) if (p.type === 'web') p.url = `file://${cwd}/box/index.html`
  return w
}

export default async ({ page, assert, main, menu, send, wait, dir, cwd }) => {
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    for (const [where, url] of [['file', `file://${cwd}/box/index.html`], ['http', `http://127.0.0.1:${server.address().port}/`]]) {
      await send({ ev: 'preview', url })
      await check({ page, assert, main, menu, wait, dir, where })
    }
  } finally {
    server.close()
  }
}

async function check({ page, assert, main, menu, wait, dir, where }) {
  const press = (id) => main(({ Menu }, x) => Menu.getApplicationMenu().getMenuItemById(x).click(), id)

  /** Points at the box while selecting, and says where the outline is against where the box is drawn. */
  const pointAt = async (shown) => {
    const name = `${where}-${shown}`
    await wait(700)
    await menu('select')
    await page.waitForSelector('div.pick')
    await wait(300)
    const stage = await page.locator('.slot:visible webview').first().evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width }
    })
    // Where the page puts the box, and how many of the window's pixels one of the page's takes, asked of the page itself.
    const inner = await main(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').executeJavaScript('innerWidth'))
    const k = stage.width / inner
    const want = { x: stage.x + 100 * k, y: stage.y + 120 * k, width: 200 * k, height: 150 * k }
    await page.mouse.move(want.x + want.width / 2, want.y + want.height / 2)
    await wait(200)
    await page.mouse.move(want.x + want.width / 2 + 1, want.y + want.height / 2 + 1)
    await page.waitForSelector('.hover')
    const got = await page.locator('.hover').evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    const off = Math.max(Math.abs(got.x - want.x), Math.abs(got.y - want.y), Math.abs(got.width - want.width), Math.abs(got.height - want.height))
    console.log(`    ${name}: scale ${k.toFixed(3)}, outline off by ${off.toFixed(1)}px`)
    assert.ok(off < 2, `${name}: the outline sits on the box (off by ${off.toFixed(1)}px)`)

    // Clicked, the box is cut out with a little air around it: blue in the middle, white at the edges.
    await page.mouse.down()
    await page.mouse.up()
    await page.waitForSelector('div.pick', { state: 'detached' })
    await wait(300)
    const path = await page.evaluate(() => document.querySelector('.attached figure:last-child img')?.getAttribute('src') ?? null)
    assert.ok(path, `${name}: the picture is attached`)
    const file = decodeURIComponent(new URL(path).pathname)
    const look = await main(({ nativeImage }, f) => {
      const img = nativeImage.createFromPath(f)
      const { width, height } = img.getSize()
      const px = img.toBitmap()
      const at = (x, y) => {
        const i = (Math.round(y) * width + Math.round(x)) * 4
        return [px[i + 2], px[i + 1], px[i]]
      }
      const blue = ([r, , b]) => b > 180 && r < 90
      return { width, height, middle: blue(at(width / 2, height / 2)), corner: blue(at(1, 1)), png: img.toPNG().toString('base64') }
    }, file)
    writeFileSync(join(dir, `${name}.png`), Buffer.from(look.png, 'base64'))
    console.log(`    ${join(dir, `${name}.png`)}  ${look.width}×${look.height}`)
    assert.ok(look.middle, `${name}: the box is in the picture`)
    assert.ok(!look.corner, `${name}: the picture is the box with air around it, not cut inside it`)
  }

  await page.waitForSelector('.slot:visible webview')
  await pointAt('zoom-100')
  await press('zoom-in')
  await press('zoom-in')
  await pointAt('zoom-in')
  await press('zoom-reset')
  await press('zoom-out')
  await press('zoom-out')
  await pointAt('zoom-out')
  await press('zoom-reset')
  // A phone's width, drawn shrunk to fit, with the window zoomed in as well.
  await menu('viewport')
  await press('zoom-in')
  await pointAt('phone-zoom-in')
  await press('zoom-reset')
  // Back to the pane's own size.
  for (let i = 0; i < 5; i++) await menu('viewport')
}
