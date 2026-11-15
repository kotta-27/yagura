// The settings dialog: native drop-downs (appearance: base-select) and the switches.
export default async ({ page, assert, shot, config }) => {
  await page.keyboard.press('Escape')
  await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
  const selects = page.locator('dialog select')
  const isOpen = (i) => selects.nth(i).evaluate((el) => el.matches(':open'))
  assert.equal(await selects.count(), 4)
  assert.equal(await selects.first().evaluate((el) => getComputedStyle(el).appearance), 'base-select')

  // A theme repaints the page at once and is kept.
  const ink = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  assert.equal(await ink(), 'rgb(0, 0, 0)', '既定は Night')
  await selects.nth(3).click()
  await page.waitForTimeout(300)
  await shot('themes')
  await page.locator('dialog select').nth(3).locator('option', { hasText: 'Paper' }).click()
  assert.equal(config().theme, 'paper')
  assert.notEqual(await ink(), 'rgb(0, 0, 0)', 'すぐ塗り替わる')
  await shot('paper')
  await selects.nth(3).click()
  await page.locator('dialog select').nth(3).locator('option', { hasText: 'Night' }).click()
  assert.equal(config().theme, 'night')

  // A click opens the list; the arrows and Enter pick from it.
  await selects.nth(1).click()
  assert.ok(await isOpen(1), 'クリックで一覧が開く')
  await page.waitForTimeout(300)
  await shot('open')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.ok(!(await isOpen(1)))
  assert.notEqual(config().agent.model, 'default', 'キーで選べる')

  // Esc closes the list, and only the list.
  await selects.nth(2).click()
  await page.keyboard.press('Escape')
  assert.ok(!(await isOpen(2)), 'Esc で一覧が閉じる')
  assert.ok(await page.locator('dialog[open]').count(), 'ダイアログは残る')

  // Picking with the pointer.
  await selects.nth(0).click()
  await page.locator('dialog select').nth(0).locator('option', { hasText: 'Terminal' }).click()
  assert.equal(config().new_tab, 'shell')

  const sound = page.locator('dialog .toggle').nth(2)
  assert.equal(await sound.getAttribute('aria-checked'), 'false')
  await sound.click()
  assert.equal(config().sound, true)
  await page.locator('dialog label.check', { hasText: 'Play a sound' }).locator('text=Play a sound').click()
  assert.equal(config().sound, false, 'ラベルのクリックでも切り替わる')
  await shot('dialog')
}
