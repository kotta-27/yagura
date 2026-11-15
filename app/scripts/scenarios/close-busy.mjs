// Closing a terminal with a program still running in it asks first; an idle shell just closes.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['shell', 'shell'], ['shell']] }], {}, cwd)

export default async ({ page, assert, wait, shot, menu }) => {
  const term = page.locator('.xterm').first()
  const dialog = page.locator('dialog[open]')
  await wait(1500)
  await term.click()
  await page.keyboard.type('sleep 60\n')
  await wait(800)

  menu('close-pane')
  await wait(400)
  assert.equal(await dialog.count(), 1, '動いているものがあれば聞く')
  assert.match(await dialog.innerText(), /sleep is still running/)
  await shot('ask')
  await page.keyboard.press('n')
  await wait(200)
  assert.equal(await page.locator('.xterm:visible').count(), 2, 'やめれば残る')

  // The whole tab: asked the same way.
  await page.locator('.tabbar .tab').first().locator('.x').click()
  await wait(400)
  assert.match(await dialog.innerText(), /Close this tab\?[\s\S]*sleep is still running/)
  await page.keyboard.press('n')

  // Once it ends, the shell closes without a word.
  await term.click()
  await page.keyboard.press('Control+C')
  await wait(600)
  menu('close-pane')
  await wait(400)
  assert.equal(await dialog.count(), 0, '何も動いていなければ聞かない')
  assert.equal(await page.locator('.xterm:visible').count(), 1)
}
