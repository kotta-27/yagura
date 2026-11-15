// The letter keys answer a question only once it has been on screen a moment and the user is
// not mid-word; "a" (always allow) needs a second press.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, send, wait, shot, main }) => {
  // What the page asks of the bridge, caught instead of sent.
  await main(({ ipcMain }) => {
    globalThis.asked = []
    ipcMain.removeHandler('agent')
    ipcMain.handle('agent', (_e, cmd) => void globalThis.asked.push(cmd))
  })
  const answers = () => main(() => globalThis.asked.filter((c) => c.cmd === 'permission'))
  const input = page.locator('.composer textarea')
  const ask = (reqId) => send({ ev: 'permission', reqId, tool: 'Bash', input: { command: 'rm -rf dist' }, reason: null, toolUseId: null, fromSub: false, always: 'Bash(rm:*) in this project' })

  await send({ ev: 'user', text: 'Clean up', notes: [], reviews: [], images: [] })
  await input.click()

  // Typing as the question arrives: the letters are text.
  await ask('r1')
  await page.keyboard.type('also')
  assert.equal(await input.inputValue(), 'also', '出た直後のキーは文字になる')
  assert.equal((await answers()).length, 0)
  await input.fill('')

  // Mid-typing (the input just emptied), a key is still text.
  await wait(700)
  await page.keyboard.type('x')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('a')
  assert.equal(await input.inputValue(), 'a', '打っている途中なら文字になる')
  await input.fill('')

  // Settled: one a only arms "always".
  await wait(700)
  await page.keyboard.press('a')
  assert.equal((await answers()).length, 0, 'a 一回では答えない')
  await shot('armed')
  assert.match(await page.locator('.approval .armed').innerText(), /Press a again/)
  await page.keyboard.press('a')
  assert.deepEqual((await answers()).map((c) => [c.reqId, c.allow, c.always]), [['r1', true, true]], 'a 二回で常に許可')
  await send({ ev: 'permission_answered', reqId: 'r1', allow: true })

  // y answers once settled.
  await ask('r2')
  await wait(700)
  await page.keyboard.press('y')
  const last = (await answers()).at(-1)
  assert.deepEqual([last.reqId, last.allow, last.always], ['r2', true, false], '落ち着いていれば y で許可')
  assert.equal(await input.inputValue(), '')
}
