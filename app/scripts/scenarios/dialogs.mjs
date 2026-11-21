// Dialogs are native modal <dialog>s: focus stays in them, Esc and a click outside close them.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'a', tabs: [['web']] }, { name: 'b', tabs: [['web']] }], {}, cwd)

export default async ({ page, assert, shot, eventually }) => {
  const open = () => page.locator('dialog[open]').count()
  const openSettings = () => page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()

  await openSettings()
  assert.equal(await open(), 1)
  assert.equal(await page.locator('dialog[open]').getAttribute('aria-label'), 'Settings')
  // Tab goes round inside the dialog, never to the panes behind it.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('dialog')), `Tab ${i + 1} 回目もダイアログの中`)
  }
  await page.keyboard.press('Escape')
  assert.equal(await open(), 0, 'Esc で閉じる')

  await openSettings()
  const card = await page.locator('dialog label.theme').nth(1).boundingBox()
  await page.mouse.click(8, 400)
  await page.waitForTimeout(250)
  assert.equal(await open(), 0, '外側をクリックすると閉じる')
  // Closed, it is gone: nothing of it takes clicks where it was (a theme card once did).
  // (It fades out first: looked at until it is gone.)
  await eventually(async () => assert.equal(await page.locator('dialog').evaluate((d) => getComputedStyle(d).display), 'none'))
  const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('dialog'), [card.x + card.width / 2, card.y + card.height / 2])
  assert.equal(hit, false, '閉じたダイアログの場所を押しても中身に当たらない')

  // A question: Enter answers yes (once), n answers no.
  const row = (t) => page.locator('nav .space', { has: page.locator('.name', { hasText: new RegExp(`^${t}$`) }) })
  await row('b').hover()
  await row('b').locator('.acts button').nth(1).click()
  await page.waitForTimeout(300)
  await shot('confirm')
  await page.keyboard.press('n')
  assert.equal(await page.locator('nav .space').count(), 2, 'n でやめる')
  await row('b').hover()
  await row('b').locator('.acts button').nth(1).click()
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  assert.equal(await page.locator('nav .space').count(), 1, 'Enter で削除')
  assert.equal(await open(), 0)

  // The kind chooser keeps its letter keys.
  await page.locator('.tabbar .add').click()
  await page.waitForTimeout(200)
  assert.equal(await open(), 1)
  await page.keyboard.press('w')
  await page.waitForTimeout(300)
  assert.equal(await open(), 0)
  assert.equal(await page.locator('.tabbar .tab').count(), 2, 'w でプレビューのタブが開く')
}
