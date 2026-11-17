// The folder yagura was started for: its space is opened on the first load, and only then.
// A reload of the page (a change to it in development, ⌘R) leaves the space in view where it is.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) =>
  ws(
    [
      { name: 'launched', tabs: [['shell']] },
      { name: 'other', cwd: '/', tabs: [['shell']] },
    ],
    { active: 1 },
    cwd,
  )

export default async ({ page, main, wait, assert }) => {
  const active = () => page.locator('nav .space.on .name').textContent()
  assert.equal(await active(), 'launched', '起動したフォルダのスペースが開く')

  await page.locator('nav .space', { hasText: 'other' }).locator('.pick').click()
  assert.equal(await active(), 'other')
  await wait(800) // the layout is saved a moment after it changes

  await main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await page.waitForLoadState('load')
  await page.locator('nav .space.on').waitFor()
  await wait(500)
  assert.equal(await active(), 'other', '再読み込みでは起動したフォルダのスペースへ戻らない')
}
