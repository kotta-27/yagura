// A picture arriving at the bottom of a conversation (a tool's screenshot, an image the user sent): it has its
// height only once it has loaded, after the view followed what came in, so the view must follow it then too —
// and still leave a view the user scrolled up where it is.
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], { folded: true }, cwd)

export default async ({ page, assert, send, wait, shot, cwd }) => {
  // A picture taller than its thumbnail's room (so it takes all of it once loaded); each under its own name, so none is cached.
  const pic = (n) => { const p = join(cwd, `shot-${n}.png`); copyFileSync(new URL('../../resources/icon.png', import.meta.url), p); return p }
  await send({ ev: 'user', text: 'Look at the page', notes: [], reviews: [], images: [] })
  for (let i = 0; i < 30; i++) await send({ ev: 'text', text: `Paragraph ${i}: ` + 'words '.repeat(40), sub: null })
  await wait(300)
  const scroller = page.locator('.scroll').first()
  const gap = () => scroller.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))
  assert.ok((await gap()) < 5, 'starts at the bottom')

  // A screenshot comes back as a tool's result: no new line in the conversation, and the picture loads after.
  await send({ ev: 'tool_use', toolUseId: 's1', name: 'mcp__yagura__browser_screenshot', input: {}, sub: null, at: Date.now() })
  await wait(100)
  await send({ ev: 'tool_result', toolUseId: 's1', text: 'Screenshot', images: [{ path: pic(1) }], isError: false, sub: null, at: Date.now() })
  await wait(800)
  const thumb = await page.locator('.scroll .thumb img').last().evaluate((img) => img.offsetHeight)
  assert.ok(thumb > 100, `the screenshot shows (${thumb}px high)`)
  assert.ok((await gap()) < 5, `follows the screenshot down (${await gap()}px from the bottom)`)
  await shot('screenshot')

  // An image the user sent, the same.
  await send({ ev: 'user', text: 'Like this', notes: [], reviews: [], images: [pic(2)] })
  await wait(800)
  assert.ok((await gap()) < 5, `follows an image the user sent (${await gap()}px from the bottom)`)

  // Scrolled up to read, a picture loading below leaves the view where it is.
  const box = await scroller.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, -60); await wait(30) }
  await wait(300)
  const top = await scroller.evaluate((el) => el.scrollTop)
  await send({ ev: 'tool_use', toolUseId: 's2', name: 'mcp__yagura__browser_screenshot', input: {}, sub: null, at: Date.now() })
  await send({ ev: 'tool_result', toolUseId: 's2', text: 'Screenshot', images: [{ path: pic(3) }], isError: false, sub: null, at: Date.now() })
  await wait(800)
  assert.equal(await scroller.evaluate((el) => el.scrollTop), top, 'a view scrolled up stays where it was')
}
