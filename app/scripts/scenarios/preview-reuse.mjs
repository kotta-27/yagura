// ⇧⌘P brings the tab's preview forward instead of adding another, and splitting again and
// again never leaves a sliver of a pane.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, wait, shot, menu }) => {
  await wait(800)
  const panes = () => page.locator('.pane:visible')
  menu('preview')
  await wait(400)
  assert.equal(await page.locator('.pane:visible .webview, .pane:visible webview').count(), 1)
  await page.locator('.pane:visible').first().click({ position: { x: 200, y: 200 } })
  await wait(200)
  menu('preview')
  menu('preview')
  await wait(400)
  assert.equal(await panes().count(), 2, 'もう一度押してもプレビューは増えない')
  assert.ok(await page.locator('.pane.focus webview').count(), 'あるプレビューにフォーカスが移る')

  // Split the focused pane over and over.
  for (let i = 0; i < 4; i++) {
    menu('split', 'row')
    await wait(250)
    await page.keyboard.press('a')
    await wait(300)
  }
  const widths = await panes().evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)))
  console.log('    widths:', widths)
  assert.ok(Math.min(...widths) >= 200, `細切れにならない (${widths})`)
  assert.ok((await page.locator('.tabbar .tab').count()) > 1, '余地がなければ新しいタブで開く')
  await page.locator('.tabbar .tab').first().click()
  await wait(300)
  const first = await panes().evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)))
  console.log('    first tab:', first)
  assert.ok(Math.min(...first) >= 200, `元のタブも細切れにならない (${first})`)
  await shot('splits')
}
