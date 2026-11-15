// The terminal version, driven inside a shell pane of a separate app instance: its own
// socket, so the yagura server in use is never touched. Run by name: npm run check -- tui-smoke
import { workspace as ws } from '../check.mjs'

export const manual = true
const REPO = new URL('../../../', import.meta.url).pathname.replace(/\/$/, '')
const SOCK = '/tmp/yagura-tui-check.sock'
const BIN = process.env.TUI_BIN || `${REPO}/tui/target/debug/yagura`

export const workspace = (cwd) => ws([{ name: 'tui', tabs: [['term']] }], { folded: true }, cwd)

export default async ({ page, shot, wait }) => {
  const term = page.locator('.xterm').first()
  await term.click()
  const type = async (text) => {
    await page.keyboard.type(text)
    await wait(150)
  }
  const prefix = (key) => page.keyboard.press('Control+q').then(() => page.keyboard.press(key))
  await type(`cd ${REPO} && clear && YAGURA_PICKER=halfblocks YAGURA_SOCKET=${SOCK} ${BIN}`)
  await page.keyboard.press('Enter')
  // The server starts, then the client attaches and asks the terminal what it supports.
  await wait(7000)
  await shot('start')
  // The first keys after attaching don't reach the server here (before these changes too):
  // one throwaway command first.
  await prefix('Escape')
  await wait(500)
  // A new tab: the chooser, with Changes in it.
  await prefix('t')
  await wait(500)
  await shot('chooser')
  await page.keyboard.press('d')
  await wait(5000)
  await shot('changes')
  // An agent beside it, the tab renamed.
  await prefix('|')
  await wait(400)
  await page.keyboard.press('a')
  await wait(2500)
  await prefix('e')
  await wait(300)
  await type('review')
  await page.keyboard.press('Enter')
  await wait(500)
  await shot('agent-and-changes')
  // Move the agent to the left.
  await prefix('ArrowLeft')
  await wait(500)
  await shot('moved')
  await prefix('?')
  await wait(500)
  await shot('help')
  await page.keyboard.press('Escape')
  // Quit the TUI, and stop its server.
  await prefix('q')
  await wait(300)
  await page.keyboard.press('y')
  await wait(800)
  await type(`YAGURA_SOCKET=${SOCK} ${BIN} kill`)
  await page.keyboard.press('Enter')
  await wait(1500)
}
