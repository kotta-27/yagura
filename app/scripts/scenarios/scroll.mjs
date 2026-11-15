// Scrolling up in a conversation while the agent writes: the view must stay where the
// user put it, not be pulled back to the bottom by each new piece of text.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], { folded: true }, cwd)

export default async ({ page, assert, send, wait, shot }) => {
  await send({ ev: 'user', text: 'Explain the layout', notes: [], reviews: [], images: [] })
  for (let i = 0; i < 40; i++) await send({ ev: 'text', text: `Paragraph ${i}: ` + 'words '.repeat(40), sub: null })
  await wait(300)
  const scroller = page.locator('.scroll').first()
  const pos = () => scroller.evaluate((el) => ({ top: Math.round(el.scrollTop), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) }))
  assert.ok((await pos()).gap < 5, 'starts at the bottom')

  // The agent keeps writing, a little at a time.
  let streaming = true
  const stream = (async () => {
    while (streaming) {
      await send({ ev: 'delta', text: 'more words ' })
      await wait(40)
    }
  })()
  // A trackpad: many small wheel steps.
  const box = await scroller.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 12; i++) {
    await page.mouse.wheel(0, -15)
    await wait(30)
  }
  await wait(400)
  const after = await pos()
  streaming = false
  await stream
  console.log('    after scrolling up while it writes:', after)
  assert.ok(after.gap > 100, `stays scrolled up (gap ${after.gap}px)`)

  // Scrolled up, a button leads back down, saying new text came in meanwhile.
  const latest = page.locator('.latest')
  assert.equal(await latest.count(), 1, 'the way down shows while scrolled up')
  assert.equal((await latest.textContent()).trim(), 'New', 'and says something new came')
  await shot('latest')
  await latest.click()
  await wait(700)
  assert.ok((await pos()).gap < 5, 'the button takes it to the bottom')
  assert.equal(await latest.count(), 0, 'and goes away there')

  // Back at the bottom, it follows again.
  await send({ ev: 'delta', text: 'and more '.repeat(60) })
  await wait(200)
  assert.ok((await pos()).gap < 5, 'follows again at the bottom')

  // A divider let go outside the window: no mouseup comes. The next move, with no button
  // held, takes the shield away so scrolling works again.
  const divider = await page.locator('.divider').first().boundingBox()
  await page.mouse.move(divider.x + divider.width / 2, divider.y + 200)
  await page.mouse.down()
  await page.mouse.move(divider.x - 40, divider.y + 200, { steps: 4 })
  assert.equal(await page.locator('.drag-shield').count(), 1, 'the shield is up while dragging')
  await page.evaluate(() => window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10, buttons: 0 })))
  await wait(100)
  assert.equal(await page.locator('.drag-shield').count(), 0, 'gone once the button is found released')
  await page.mouse.up()
}
