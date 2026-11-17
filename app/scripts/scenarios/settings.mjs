// The settings dialog: native drop-downs (appearance: base-select) and the switches.
export default async ({ page, assert, shot, config, main, eventually, send }) => {
  await page.keyboard.press('Escape')
  // The models the bridge would list.
  await send({ id: '', ev: 'models', list: [
    { value: 'default', displayName: 'Default', description: '' },
    { value: 'sonnet', displayName: 'Sonnet', description: '' },
    { value: 'haiku', displayName: 'Haiku', description: '' },
  ] })
  await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
  const selects = page.locator('dialog select')
  const isOpen = (i) => selects.nth(i).evaluate((el) => el.matches(':open'))
  assert.equal(await selects.count(), 6, '新しいタブ・モデル・権限・音・フォント 2 つ')
  assert.equal(await selects.first().evaluate((el) => getComputedStyle(el).appearance), 'base-select')

  // A theme repaints the page at once and is kept; the arrow keys walk the pictures.
  const ink = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const theme = (name) => page.locator('dialog .themes label', { hasText: name })
  assert.equal(await ink(), 'rgb(0, 0, 0)', '既定は Night')
  assert.ok(await page.locator('dialog .themes input[value=night]').isChecked())
  await theme('Paper').click()
  await eventually(() => assert.equal(config().theme, 'paper'))
  assert.notEqual(await ink(), 'rgb(0, 0, 0)', 'すぐ塗り替わる')
  await page.waitForTimeout(200)
  await shot('paper')
  await page.keyboard.press('ArrowRight')
  await eventually(() => assert.equal(config().theme, 'sand', '矢印キーで隣へ'))
  await theme('Night').click()
  await eventually(() => assert.equal(config().theme, 'night'))
  await page.waitForTimeout(200)
  await shot('themes')

  // A click opens the list; the arrows and Enter pick from it.
  await selects.nth(1).click()
  assert.ok(await isOpen(1), 'クリックで一覧が開く')
  await page.waitForTimeout(300)
  await shot('open')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.ok(!(await isOpen(1)))
  await eventually(() => assert.notEqual(config().agent.model, 'default', 'キーで選べる'))

  // Esc closes the list, and only the list.
  await selects.nth(2).click()
  await page.keyboard.press('Escape')
  assert.ok(!(await isOpen(2)), 'Esc で一覧が閉じる')
  assert.ok(await page.locator('dialog[open]').count(), 'ダイアログは残る')

  // Picking with the pointer.
  await selects.nth(0).click()
  await page.locator('dialog select').nth(0).locator('option', { hasText: 'Terminal' }).click()
  await eventually(() => assert.equal(config().new_tab, 'shell'))

  // The sound: off, a tone of the app's own, or a macOS sound (played by afplay; counted here).
  assert.equal(await selects.nth(3).inputValue(), 'off', 'テストでは消してある')
  await selects.nth(3).click()
  await page.waitForTimeout(300)
  await shot('sounds')
  await selects.nth(3).locator('option', { hasText: 'Chime' }).click()
  await eventually(() => assert.equal(config().sound, true))
  await eventually(() => assert.equal(config().chime, 'chime'))
  const macs = await selects.nth(3).locator('optgroup option').count()
  if (macs) {
    await selects.nth(3).selectOption('mac:Glass')
    await eventually(() => assert.equal(config().chime, 'mac:Glass'))
    assert.deepEqual(await main(() => globalThis.yaguraSounds), ['Glass'], '選んだ音が鳴る')
  }
  await selects.nth(3).selectOption('off')
  await eventually(() => assert.equal(config().sound, false))
  await eventually(() => assert.equal(config().chime, macs ? 'mac:Glass' : 'chime', '消しても選んだ音は覚えている'))
  await shot('dialog')
}
