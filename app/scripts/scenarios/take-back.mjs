// A message stopped with Esc before the agent has answered it goes back to the input, to be edited and
// sent again; once the agent has started on it, stopping leaves the input alone.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, send, wait, assert, shot }) => {
  const input = page.locator('.agent:visible textarea').first()
  const done = () => send({ ev: 'result', ok: false, cost: 0, turns: 1, durationMs: 10 })
  await wait(600)

  // Stopped before any answer: what was sent comes back, and what was typed since stays after it.
  await input.fill('Make the header sticky')
  await input.press('Enter')
  await wait(300)
  assert.equal(await input.inputValue(), '', '送ったら入力欄は空')
  await input.pressSequentially('and the footer')
  await input.press('Escape')
  await wait(200)
  assert.equal(await input.inputValue(), 'Make the header sticky\nand the footer', '送った文面が先頭に戻る')
  await shot('taken-back')
  await done()
  await wait(200)

  // Answered, then stopped: the input stays as it is.
  await input.fill('Now the sidebar')
  await input.press('Enter')
  await wait(300)
  await send({ ev: 'delta', text: 'Looking at the sidebar' })
  await wait(100)
  await input.press('Escape')
  await wait(200)
  assert.equal(await input.inputValue(), '', '答え始めたあとは戻さない')
  await done()
}
