// Keys go where the focus mark is: after moving between panes, switching tabs and spaces,
// and closing a dialog.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) =>
  ws([{ name: 'a', tabs: [['shell', 'web'], ['agent'], ['shell']] }, { name: 'b', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, wait, menu }) => {
  // Which pane holds the keyboard: its id, from the pane box around the focused element.
  const where = () =>
    page.evaluate(() => {
      const el = document.activeElement
      const box = el?.closest('[data-pane]')
      return box ? `${box.getAttribute('data-pane')}:${el.tagName.toLowerCase()}` : el?.tagName ?? null
    })
  const at = async (label, want) => {
    await wait(350)
    const got = await where()
    assert.ok(got?.startsWith(want + ':'), `${label}: ${got}`)
  }
  await wait(1500)
  await at('起動直後', 'p2')

  menu('focus', 'right')
  await at('右のプレビューへ', 'p3')
  menu('focus', 'left')
  await at('左のシェルへ戻る', 'p2')

  menu('tab', 1)
  await at('タブ 2 の agent', 'p5')
  menu('tab', 2)
  await at('タブ 3 のシェル', 'p7')

  menu('switcher')
  await wait(300)
  await page.keyboard.press('Escape')
  await at('⌘K を Esc で閉じた後', 'p7')

  await page.locator('nav .space').nth(1).click()
  await at('スペース b の agent', 'p10')
  await page.locator('nav .space').nth(0).click()
  await at('スペース a に戻る', 'p7')
}
