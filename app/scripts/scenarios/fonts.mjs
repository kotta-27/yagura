// Settings → the interface font and the code and terminal font, from those installed: the lists,
// applying at once (terminals too), being kept, and going back to the default.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'shell']] }], {}, cwd)

export default async ({ page, assert, shot, config, eventually, wait }) => {
  await wait(800)
  const rootVar = (name) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
  // What xterm draws in, as it sets it on its own elements.
  const termFont = () => page.evaluate(() => [...document.querySelectorAll('.xterm, .xterm *')].map((e) => e.style.fontFamily).find(Boolean) ?? '')
  const termCols = () => page.evaluate(() => document.querySelector('.xterm-rows > div')?.textContent.length ?? 0)
  const defaultUi = await rootVar('--ui')
  const defaultMono = await rootVar('--mono')
  const defaultTerm = await termFont()
  assert.match(defaultTerm, /JetBrains Mono/)

  await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
  const ui = page.locator('dialog .font-select').nth(0)
  const mono = page.locator('dialog .font-select').nth(1)
  await eventually(async () => assert.ok((await ui.locator('option').count()) > 20, 'インストール済みのフォントが並ぶ'))
  const uiNames = await ui.locator('option').allTextContents()
  const monoNames = await mono.locator('option').allTextContents()
  console.log(`    ${uiNames.length - 1} fonts, ${monoNames.length - 1} monospaced: ${monoNames.slice(1).join(', ')}`)
  assert.equal(uiNames[0], 'Default (JetBrains Mono)')
  assert.ok(monoNames.includes('Menlo'), '等幅の一覧に Menlo がある')
  assert.ok(!monoNames.some((n) => /dings/i.test(n)), '記号のフォントは等幅の一覧に出ない')
  assert.ok(!monoNames.includes('Helvetica Neue') && uiNames.includes('Helvetica Neue'), 'プロポーショナルは等幅の一覧に出ない')
  assert.ok(monoNames.length < uiNames.length)
  assert.equal(await ui.locator('option', { hasText: 'Georgia' }).first().evaluate((el) => el.style.fontFamily.replace(/"/g, '')), 'Georgia', '各項目はそのフォントで見える')

  // The list open, each name in its own font, and a sample beside it in the font under the pointer.
  const sample = (select) => select.locator('.font-sample')
  const sampleFont = (select) => sample(select).evaluate((el) => getComputedStyle(el).fontFamily)
  await ui.click()
  await wait(300)
  assert.ok(await sample(ui).isVisible(), '開くと見本が出る')
  assert.equal((await sample(ui).locator('.sample-name').textContent()).trim(), 'Default', '最初は選んでいるフォント')
  assert.match(await sampleFont(ui), /JetBrains Mono/)
  await ui.locator('option', { hasText: 'Georgia' }).first().hover()
  await eventually(async () => assert.match(await sampleFont(ui), /^"?Georgia"?, "Zen Kaku Gothic New"/, 'hover したフォントで見本が描かれる'))
  assert.equal((await sample(ui).locator('.sample-name').textContent()).trim(), 'Georgia')
  const listBox = await ui.locator('.font-list').boundingBox()
  const sampleBox = await sample(ui).boundingBox()
  assert.ok(sampleBox.x >= listBox.x + listBox.width - 1, '見本は一覧の横にあり、重ならない')
  await shot('ui-sample')
  // The keys move through the list, and the sample follows.
  await page.keyboard.press('ArrowDown')
  await eventually(async () => assert.doesNotMatch(await sampleFont(ui), /Georgia/, '矢印キーでも見本が変わる'))
  await page.keyboard.press('Escape')
  await wait(200)
  assert.equal(config().font_ui, undefined, '見るだけでは選ばれない')
  assert.doesNotMatch(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /Georgia/)

  // The code font's sample: code, a command and Japanese.
  await mono.click()
  await wait(300)
  await mono.locator('option', { hasText: 'Menlo' }).first().hover()
  await eventually(async () => assert.match(await sampleFont(mono), /^"?Menlo"?/))
  assert.match(await sample(mono).locator('pre').textContent(), /0O 1lI/)
  await shot('mono-sample')
  await page.keyboard.press('Escape')
  await wait(200)

  await ui.selectOption('Georgia')
  await mono.selectOption('Menlo')
  await eventually(() => assert.deepEqual([config().font_ui, config().font_mono], ['Georgia', 'Menlo'], '保存される'))
  assert.match(await rootVar('--ui'), /^"Georgia", 'Zen Kaku Gothic New'/, 'すぐに画面に効く')
  assert.match(await rootVar('--mono'), /^"Menlo"/)
  assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /Georgia/)
  await eventually(async () => assert.match(await termFont(), /^"?Menlo"?, "Zen Kaku Gothic New"/, 'ターミナルも変わる'))
  await shot('settings-chosen')
  await page.keyboard.press('Escape')
  await wait(300)
  await shot('window-chosen')
  console.log(`    terminal columns with Menlo: ${await termCols()}`)

  // Back to the default: nothing kept, and the window as it was.
  await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
  await ui.selectOption('')
  await mono.selectOption('')
  await eventually(() => assert.deepEqual([config().font_ui, config().font_mono], [undefined, undefined], '既定に戻すと設定から消える'))
  assert.equal(await rootVar('--ui'), defaultUi)
  assert.equal(await rootVar('--mono'), defaultMono)
  await eventually(async () => assert.equal(await termFont(), defaultTerm))
}
