// Leaving a tab and coming back keeps where its conversation was scrolled to: at the bottom
// it is still at the bottom (with what came in meanwhile), scrolled up it is where it was.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'a', tabs: [['agent'], ['agent']] }, { name: 'b', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, send, wait, menu }) => {
  await send({ ev: 'user', text: 'Explain', notes: [], reviews: [], images: [] })
  for (let i = 0; i < 40; i++) await send({ ev: 'text', text: `Paragraph ${i}: ` + 'words '.repeat(40), sub: null })
  await wait(300)
  const scroller = page.locator('.scroll:visible')
  const pos = () => scroller.evaluate((el) => ({ top: Math.round(el.scrollTop), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) }))
  assert.ok((await pos()).gap < 5, 'starts at the bottom')

  // At the bottom: away and back, by tab and by space.
  menu('tab', 1)
  await wait(300)
  menu('tab', 0)
  await wait(300)
  console.log('    back from a tab:', await pos())
  assert.ok((await pos()).gap < 5, 'タブを行き来しても一番下のまま')
  await page.locator('nav .space').nth(1).click()
  await wait(300)
  await send({ ev: 'text', text: 'More while away. ' + 'words '.repeat(60), sub: null })
  await page.locator('nav .space').nth(0).click()
  await wait(300)
  console.log('    back from a space:', await pos())
  assert.ok((await pos()).gap < 5, '離れている間に来た分も含めて一番下')

  // A pane in a tab not in view, written to while there: shown, it is at the bottom.
  for (let i = 0; i < 40; i++) await send({ id: 'p4', ev: 'text', text: `Behind ${i}: ` + 'words '.repeat(40), sub: null })
  menu('tab', 1)
  await wait(300)
  console.log('    tab written to behind:', await pos())
  assert.ok((await pos()).gap < 5, '裏のタブで書かれた分も一番下で見える')
  menu('tab', 0)
  await wait(300)

  // Scrolled up: kept where it was.
  await scroller.evaluate((el) => el.scrollTo(0, 1500))
  await page.mouse.move(800, 400)
  await page.mouse.wheel(0, -10)
  await wait(300)
  const before = (await pos()).top
  menu('tab', 1)
  await wait(300)
  menu('tab', 0)
  await wait(300)
  console.log('    scrolled up, back:', await pos(), 'was', before)
  assert.ok(Math.abs((await pos()).top - before) < 5, '上にスクロールした位置も保つ')
}
