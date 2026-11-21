// ⌘+ / ⌘- / ⌘0: the whole window's text size, kept across reloads.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'term']] }], {}, cwd)

export default async ({ page, assert, shot, main, wait, dir }) => {
  const press = (id) => main(({ Menu }, x) => Menu.getApplicationMenu().getMenuItemById(x).click(), id)
  const factor = () => main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
  const kept = () => JSON.parse(readFileSync(join(dir, 'state', 'app-window.json'), 'utf8')).zoom
  const cols = () => page.locator('.xterm-rows > div').first().evaluate((el) => el.textContent.length).catch(() => 0)

  // From 100%, whatever zoom the check started the window at (--zoom): this scenario zooms it itself.
  await press('zoom-reset')
  await wait(800)
  const widthBefore = await page.evaluate(() => innerWidth)
  await press('zoom-in')
  await press('zoom-in')
  await wait(400)
  assert.ok((await factor()) > 1.15, '2 段階で大きくなる')
  assert.equal(kept(), 1, '倍率が保存される')
  assert.match(await page.locator('.toast, [class*=flash]').first().innerText().catch(() => ''), /Text size \d+%/)
  assert.ok((await page.evaluate(() => innerWidth)) < widthBefore, 'CSS の幅が狭まる（文字が大きい）')
  // The window as it really looks (Playwright's own screenshot does not account for the zoom).
  const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(join(dir, 'bigger.png'), Buffer.from(png, 'base64'))
  console.log('    ' + join(dir, 'bigger.png'))

  // A reload comes back at the same size.
  await main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await page.waitForSelector('.sidebar')
  await wait(800)
  assert.ok((await factor()) > 1.15, '再読み込み後も大きいまま')

  await press('zoom-out')
  await press('zoom-out')
  await press('zoom-out')
  await wait(300)
  assert.ok((await factor()) < 1, '小さくもできる')
  await press('zoom-reset')
  await wait(300)
  assert.equal(await factor(), 1, '⌘0 で元の大きさ')
  assert.equal(kept(), 0)

  // Small, the name in the sidebar still starts clear of the traffic lights (which stay ~76px wide).
  for (let i = 0; i < 6; i++) await press('zoom-out')
  await wait(300)
  const z = await factor()
  const left = await page.locator('.sidebar .full header .mark').evaluate((el) => el.getBoundingClientRect().left)
  assert.ok(left * z >= 76, `縮小しても信号機に重ならない（${Math.round(left * z)}px）`)
  const small = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage({ x: 0, y: 0, width: 420, height: 140 })).toPNG().toString('base64'))
  writeFileSync(join(dir, 'smallest.png'), Buffer.from(small, 'base64'))
  console.log('    ' + join(dir, 'smallest.png'))
  await press('zoom-reset')
}
