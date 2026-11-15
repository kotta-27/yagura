// Selecting text copies it, in the agent's conversation and in a terminal; a click later doesn't copy it again.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'yagura', tabs: [['agent', 'shell']] }], {}, cwd)

export default async ({ page, assert, wait, shot }) => {
  await page.keyboard.press('Escape')
  // Kept off the system clipboard: the copies are only counted.
  await page.evaluate(() => {
    window.copied = []
    navigator.clipboard.writeText = async (t) => void window.copied.push(t)
  })
  const copied = () => page.evaluate(() => window.copied)

  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await page.mouse.up()
    await wait(100)
  }

  // A message the user sent, dragged across.
  const said = await page.locator('.agent .text.selectable').first().boundingBox()
  const y = said.y + said.height / 2
  await drag({ x: said.x + 1, y }, { x: said.x + said.width - 1, y })
  assert.deepEqual(await copied(), ['（シナリオの会話）'], 'ドラッグで選ぶとコピー')
  assert.equal(await page.locator('.toast').innerText(), 'Copied', 'コピーしたと知らせる')
  await shot('toast')

  // A click on a button leaves the clipboard alone.
  await page.locator('.agent .chip').first().click()
  await page.keyboard.press('Escape')
  await wait(100)
  assert.equal((await copied()).length, 1, '選択と関係ないクリックではコピーしない')

  // The terminal: print a word, then double-click it.
  const term = page.locator('.term')
  await term.click()
  await page.keyboard.type('echo yagura-copy-test\n')
  await wait(800)
  const row = page.locator('.term .xterm-rows > div', { hasText: /^yagura-copy-test/ }).first()
  const r = await row.boundingBox()
  await page.mouse.dblclick(r.x + 20, r.y + r.height / 2)
  await wait(150)
  const all = await copied()
  console.log(all)
  assert.equal(all.at(-1), 'yagura-copy-test', 'ターミナルでも選ぶとコピー')
}
