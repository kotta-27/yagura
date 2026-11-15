// The app's own tooltips: from `title`, after a pause, kept inside the window, the title put back after.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'yagura', tabs: [['agent', 'web']] }], {}, cwd)

export default async ({ page, assert, shot, wait }) => {
  await page.keyboard.press('Escape')
  const tip = page.locator('.tip')
  const open = () => tip.evaluate((el) => el.matches(':popover-open'))
  const box = () => tip.boundingBox()
  const W = await page.evaluate(() => innerWidth)

  // The sidebar's fold button, at the window's left edge.
  const fold = page.locator('.sidebar .fold')
  await fold.hover()
  assert.equal(await fold.getAttribute('title'), null, 'ホバー中は title を退避（OS のツールチップを出さない）')
  assert.equal(await open(), false, 'すぐには出ない')
  await wait(700)
  assert.equal(await open(), true, '少し待つと出る')
  assert.equal(await tip.innerText(), 'Collapse sidebar (⌘B)')
  const b1 = await box()
  const f = await fold.boundingBox()
  assert.ok(b1.y >= f.y + f.height, '要素の下に出る')
  assert.ok(b1.x >= 0 && b1.x + b1.width <= W, '窓からはみ出さない')
  await shot('left-edge', { x: 0, y: 0, width: 420, height: 120 })

  // Straight on to the next one: no second wait.
  const add = page.locator('.tabbar .add')
  await add.hover()
  await wait(60)
  assert.equal(await open(), true, '続けてなら待たずに出る')
  assert.equal(await tip.innerText(), 'New tab (⌘T)')
  assert.equal(await fold.getAttribute('title'), 'Collapse sidebar (⌘B)', '離れたら title を戻す')

  // A pane's close button, at the right edge.
  const close = page.locator('.slot header button[title^="Close"]').last()
  await page.mouse.move(W / 2, 400)
  await wait(500)
  assert.equal(await open(), false, '離れると消える')
  await close.hover()
  await wait(700)
  assert.equal(await tip.innerText(), 'Close (⌘W)')
  const b2 = await box()
  assert.ok(b2.x + b2.width <= W, '右端でも窓に収まる')
  await shot('right-edge', { x: W - 420, y: 0, width: 420, height: 140 })

  // A press puts it away.
  await page.mouse.down()
  assert.equal(await open(), false, '押すと消える')
  await page.mouse.move(W / 2, 400)
  await page.mouse.up()

  // At the window's foot: shown above.
  const changes = page.locator('button[title^="Open changes"]')
  const s = await changes.boundingBox()
  await changes.hover()
  await wait(700)
  const b3 = await box()
  assert.ok(b3.y + b3.height <= s.y, '下に余地がなければ上に出る')
  await shot('bottom', { x: Math.max(0, s.x - 300), y: s.y - 80, width: 420, height: 120 })
}
