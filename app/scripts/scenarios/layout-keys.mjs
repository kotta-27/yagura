// Keyboard and pointer for the layout: ⌘K actions show their keys, tabs reorder by dragging and
// by keys, panes resize and even out, spaces switch, ⌘R reloads the preview.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) =>
  ws([{ name: 'a', tabs: [['agent', 'web'], ['agent'], ['agent']], tabNames: ['one', 'two', 'three'] }, { name: 'b', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, wait, shot, menu }) => {
  await wait(800)
  const tabs = () => page.locator('.tabbar .tab .title').allTextContents()

  // ⌘K: actions with their keys.
  menu('switcher')
  await wait(300)
  await page.keyboard.type('split')
  await wait(200)
  const rows = await page.locator('.switcher .row').allInnerTexts()
  assert.ok(rows.some((r) => /Split right/.test(r) && /⌘D/.test(r)), `split が見つかりキーも出る: ${rows}`)
  await page.locator('.switcher input').fill('')
  await wait(200)
  await shot('switcher')
  await page.keyboard.press('Escape')

  // Tabs: drag "three" before "one"; then move it right by key.
  const from = page.locator('.tabbar .tab').nth(2)
  const to = page.locator('.tabbar .tab').nth(0)
  await from.dragTo(to, { targetPosition: { x: 5, y: 10 } })
  await wait(300)
  assert.deepEqual(await tabs(), ['three', 'one', 'two'], 'ドラッグで並べ替え')
  menu('tab', 0)
  menu('tab-move', 1)
  await wait(200)
  assert.deepEqual(await tabs(), ['one', 'three', 'two'], 'キーで右へ')

  // Resize and even out.
  menu('tab', 0)
  await wait(300)
  const width = () => page.locator('.pane:visible').first().evaluate((e) => e.getBoundingClientRect().width)
  const w0 = await width()
  menu('resize', 'right')
  menu('resize', 'right')
  await wait(200)
  assert.ok((await width()) > w0 + 50, '⌃⌘→ で広がる')
  menu('equalize')
  await wait(200)
  assert.ok(Math.abs((await width()) - w0) < 3, '均等に戻る')
  menu('resize', 'left')
  await wait(100)
  await page.locator('.divider:visible').first().dblclick()
  await wait(200)
  assert.ok(Math.abs((await width()) - w0) < 3, '区切りのダブルクリックで半分ずつ')

  // Spaces by key.
  menu('space-step', 1)
  await wait(200)
  assert.match(await page.locator('nav .space.on').innerText(), /^b/)
  menu('space', 0)
  await wait(200)
  assert.match(await page.locator('nav .space.on').innerText(), /^a/)

  // ⌘R: the preview, not the app.
  await page.evaluate(() => (window.__alive = true))
  menu('reload-preview')
  await wait(400)
  assert.ok(await page.evaluate(() => window.__alive), 'アプリは再読み込みされない')
}
