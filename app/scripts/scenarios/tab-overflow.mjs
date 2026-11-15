// More tabs than fit: they narrow, the strip scrolls, the open one stays in view, and the
// new-tab button stays put. ⌘9 is the last tab.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'many', tabs: Array.from({ length: 16 }, () => ['agent']), tabNames: Array.from({ length: 16 }, (_, i) => `feature branch ${i + 1}`) }], {}, cwd)

export default async ({ page, assert, wait, shot, menu }) => {
  await wait(800)
  const strip = page.locator('.tabbar .tabs')
  const inView = (loc) =>
    Promise.all([strip.boundingBox(), loc.boundingBox()]).then(([s, t]) => t.x >= s.x - 1 && t.x + t.width <= s.x + s.width + 1)
  const add = page.locator('.tabbar .add')
  const bar = await page.locator('.tabbar').boundingBox()
  const plus = await add.boundingBox()
  assert.ok(plus.x + plus.width <= bar.x + bar.width, '＋ は見えている')
  const widths = await page.locator('.tabbar .tab').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width))
  assert.ok(widths.slice(1).every((w) => w < 200), `閉じているタブは縮む ${widths.slice(0, 3)}`)

  menu('tab', 8)
  await wait(400)
  const last = page.locator('.tabbar .tab').last()
  assert.ok(await last.evaluate((e) => e.classList.contains('on')), '⌘9 で最後のタブ')
  assert.ok(await inView(last), '最後のタブがスクロールで見える')
  await shot('last')

  menu('tab', 0)
  await wait(400)
  assert.ok(await inView(page.locator('.tabbar .tab').first()), '最初へ戻っても見える')
  await shot('first')
}
