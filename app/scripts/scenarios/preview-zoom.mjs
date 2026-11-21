// A preview laid out for a wider screen than the pane (PC 1280) stays inside the pane at any window zoom (⌘+ / ⌘-):
// the page's right edge is drawn at the pane's right edge, not past it.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

// A page as wide as its window, with a red bar at its right edge and a blue one at its left.
const PAGE = `<!doctype html><style>html,body{margin:0;height:100%;background:#fff}
i{position:fixed;top:0;bottom:0;width:24px}.l{left:0;background:#00f}.r{right:0;background:#f00}</style><i class=l></i><i class=r></i>`

export const files = { 'wide/index.html': PAGE }

export const workspace = (cwd) => {
  const w = ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)
  for (const p of Object.values(w.panes)) if (p.type === 'web') Object.assign(p, { url: `file://${cwd}/wide/index.html`, viewport: { width: 1280 } })
  return w
}

export default async ({ page, assert, main, wait, dir }) => {
  const press = (id) => main(({ Menu }, x) => Menu.getApplicationMenu().getMenuItemById(x).click(), id)
  // From 100%, whatever zoom the check started the window at (--zoom): this scenario zooms it itself.
  await press('zoom-reset')

  /** How much red and blue show in the pane's leftmost and rightmost strips, as the window really draws it. */
  const edges = async (name) => {
    await wait(700)
    const box = await page.locator('.slot:visible .stage').first().evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    const seen = await main(
      async ({ BrowserWindow }, b) => {
        const wc = BrowserWindow.getAllWindows()[0].webContents
        const z = wc.getZoomFactor()
        const rect = { x: Math.round(b.x * z), y: Math.round(b.y * z), width: Math.round(b.width * z), height: Math.round(b.height * z) }
        const img = await wc.capturePage(rect)
        const { width, height } = img.getSize()
        const px = img.toBitmap() // BGRA
        const count = (x0, x1, red) => {
          let n = 0
          for (let y = 0; y < height; y += 4)
            for (let x = x0; x < x1; x++) {
              const i = (y * width + x) * 4
              const [bl, g, r] = [px[i], px[i + 1], px[i + 2]]
              if (red ? r > 200 && g < 80 && bl < 80 : bl > 200 && g < 80 && r < 80) n++
            }
          return n
        }
        const strip = Math.max(4, Math.round(width * 0.02))
        return { z, right: count(width - strip, width, true), left: count(0, strip, false), png: img.toPNG().toString('base64') }
      },
      box,
    )
    writeFileSync(join(dir, `${name}.png`), Buffer.from(seen.png, 'base64'))
    console.log(`    ${join(dir, `${name}.png`)}  zoom ${seen.z.toFixed(2)}  red ${seen.right} blue ${seen.left}`)
    return seen
  }

  await page.waitForSelector('.slot:visible .stage')
  const plain = await edges('zoom-100')
  assert.ok(plain.right > 0 && plain.left > 0, '100%: both edges of the page are in the pane')

  await press('zoom-out')
  await press('zoom-out')
  const small = await edges('zoom-out')
  assert.ok(small.z < 0.9, 'the window is zoomed out')
  assert.ok(small.right > 0, 'zoomed out: the right edge of the page is still in the pane')
  assert.ok(small.left > 0, 'zoomed out: the left edge too')

  await press('zoom-reset')
  await press('zoom-in')
  await press('zoom-in')
  const big = await edges('zoom-in')
  assert.ok(big.z > 1.1, 'the window is zoomed in')
  assert.ok(big.right > 0, 'zoomed in: the page reaches the right edge of the pane (no gap)')

  // Its CSS width stays the screen's, though a file:// page is zoomed along with the window (it was 1280 / 1.2).
  const cssWidth = () => main(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview').executeJavaScript('innerWidth'))
  assert.equal(await cssWidth(), 1280, 'zoomed in: the page is still laid out 1280 wide')
  await press('zoom-out')
  await wait(700)
  assert.equal(await cssWidth(), 1280, 'after another zoom: still 1280')
  await press('zoom-reset')
}
