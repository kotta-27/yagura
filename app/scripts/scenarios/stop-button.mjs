// The button that interrupts an agent at work: solid like the send button it stands in for, a filled
// square, a spinner once asked to stop; on dark and light themes alike.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, send, wait, assert, shot }) => {
  const button = page.locator('.agent .row .btn').last()
  const clip = async () => {
    const b = await page.locator('.agent .row').boundingBox()
    return { x: b.x + b.width - 220, y: b.y - 6, width: 230, height: b.height + 40 }
  }
  await wait(600)
  assert.match(await button.getAttribute('class'), /primary/, '待っている間は送信ボタン')
  await send({ ev: 'user', text: 'Work on it', notes: [], reviews: [], images: [] })
  await wait(300)
  assert.match(await button.getAttribute('class'), /\bstop\b/, '動いている間は止めるボタン')
  assert.ok(await button.locator('.stop-glyph').isVisible(), '塗りの四角')
  const colours = await button.evaluate((el) => {
    const s = getComputedStyle(el)
    return { bg: s.backgroundColor, fg: s.color }
  })
  assert.notEqual(colours.bg, 'rgba(0, 0, 0, 0)', '塗られている')
  await shot('dark', await clip())
  await button.hover()
  await wait(150)
  await shot('dark-hover', await clip())

  // Light theme: the same button, its colours turned round.
  await page.evaluate(() => {
    const root = document.documentElement.style
    for (const [k, v] of Object.entries({ '--text': '#2b2b2b', '--bright': '#000000', '--ink': '#fbfaf7', '--lift': '#ecebe6' })) root.setProperty(k, v)
  })
  await page.mouse.move(5, 5)
  await wait(150)
  await shot('light', await clip())

  // Asked to stop: a spinner until the agent says it has (the quiet bridge never does here).
  await button.click()
  await wait(200)
  assert.ok(await button.isDisabled(), '止めている間は押せない')
  assert.ok(await button.locator('.spinner').isVisible(), '止めている間はくるくる')
  // (Under the pointer, the app's tooltip holds the title aside as data-tip.)
  assert.equal(await button.evaluate((el) => el.getAttribute('title') ?? el.dataset.tip), 'Stopping…')
  await shot('stopping', await clip())
}
