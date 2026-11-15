// Naming a tab: double-click, Enter / Esc / leaving the field, and an empty name.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['web'], ['web']] }], {}, cwd)

export default async ({ page, assert, shot, saved }) => {
  const titles = () => page.locator('.tabbar .tab .title').allTextContents()
  const field = page.locator('.tabbar input.rename')
  const tab = (i) => page.locator('.tabbar .tab').nth(i)

  await tab(0).dblclick()
  await field.fill('設計メモ')
  await shot('editing', { x: 0, y: 0, width: 900, height: 60 })
  await page.keyboard.press('Enter')
  assert.deepEqual(await titles(), ['設計メモ', 'Preview'])

  await tab(1).dblclick()
  await field.fill('zzz')
  await page.keyboard.press('Escape')
  assert.deepEqual(await titles(), ['設計メモ', 'Preview'], 'Esc は取り消す')

  await tab(0).dblclick()
  assert.equal(await field.inputValue(), '設計メモ', '今の名前が入っている')
  await field.fill('')
  await page.keyboard.press('Enter')
  assert.deepEqual(await titles(), ['Preview', 'Preview'], '空にするとペインの名前に戻る')

  await tab(1).dblclick()
  await field.fill('preview 2')
  await page.locator('nav').click()
  assert.deepEqual(await titles(), ['Preview', 'preview 2'], '外をクリックすると確定')
  assert.deepEqual((await saved()).spaces[0].tabs.map((t) => t.name ?? null), [null, 'preview 2'])
  await shot('done', { x: 0, y: 0, width: 900, height: 60 })
}
