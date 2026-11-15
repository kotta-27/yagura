// Renaming and removing spaces.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) =>
  ws(
    [
      { name: 'alpha', tabs: [['web']] },
      { name: 'beta', branch: 'yagura/beta', tabs: [['web']] },
      { name: 'gamma', tabs: [] },
    ],
    { active: 2 },
    cwd,
  )

export default async ({ page, assert, shot, saved }) => {
  const names = () => page.locator('nav .space .name').allTextContents()
  const row = (text) => page.locator('nav .space', { hasText: text })
  const field = page.locator('input.rename')
  const active = () => page.locator('nav .space.on .name').textContent()

  await row('alpha').locator('.pick').dblclick()
  await field.fill('アルファ 改')
  await shot('rename')
  await page.keyboard.press('Enter')

  await row('beta').hover()
  await shot('hover', { x: 0, y: 0, width: 320, height: 360 })
  await row('beta').locator('.acts button').first().click()
  await field.fill('zzz')
  await page.keyboard.press('Escape')

  await row('gamma').locator('.pick').dblclick()
  await field.fill('   ')
  await page.keyboard.press('Enter')
  assert.deepEqual(await names(), ['アルファ 改', 'beta', 'gamma'])

  // Removing one before the space in view leaves the view where it is.
  await row('アルファ').hover()
  await row('アルファ').locator('.acts button').nth(1).click()
  await page.waitForTimeout(300)
  await shot('confirm')
  await page.locator('.dialog .btn.primary').click()
  assert.deepEqual(await names(), ['beta', 'gamma'])
  assert.equal(await active(), 'gamma')

  await row('beta').hover()
  await row('beta').locator('.acts button').nth(1).click()
  assert.match(await page.getByText('Delete space').locator('..').innerText(), /worktree folder and branch yagura\/beta are kept/)
  await page.locator('.dialog .btn.primary').click()
  assert.deepEqual(await names(), ['gamma'])
  assert.equal(await page.locator('nav .space .acts button').count(), 1, '最後の 1 つには削除ボタンがない')

  const w = await saved()
  assert.deepEqual(w.spaces.map((s) => s.name), ['gamma'])
  assert.deepEqual(Object.keys(w.panes), [])
}
