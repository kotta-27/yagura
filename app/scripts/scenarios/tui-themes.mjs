// The terminal version in two themes, and its Settings switching them. Runs with a HOME of its
// own (so ~/.yagura is never touched) and its own socket. Run by name: npm run check -- tui-themes
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { workspace as ws } from '../check.mjs'

export const manual = true
const REPO = new URL('../../../', import.meta.url).pathname.replace(/\/$/, '')
const HOME = '/tmp/yagura-tui-themes-home'
const SOCK = '/tmp/yagura-tui-themes.sock'
const BIN = process.env.TUI_BIN || `${REPO}/tui/target/debug/yagura`

export const workspace = (cwd) => ws([{ name: 'tui', tabs: [['term']] }], { folded: true }, cwd)

export default async ({ page, shot, wait, assert }) => {
  // A server left by an earlier run would keep its theme and tabs.
  try {
    execFileSync(BIN, ['kill'], { env: { ...process.env, HOME, YAGURA_SOCKET: SOCK }, stdio: 'ignore' })
  } catch {}
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(`${HOME}/.yagura`, { recursive: true })
  writeFileSync(`${HOME}/.yagura/config.json`, JSON.stringify({ theme: 'night' }))
  await page.locator('.xterm').first().click()
  const type = async (text) => {
    await page.keyboard.type(text)
    await wait(150)
  }
  const prefix = (key) => page.keyboard.press('Control+q').then(() => page.keyboard.press(key))
  await type(`cd ${REPO} && clear && HOME=${HOME} YAGURA_SOCKET=${SOCK} ${BIN}`)
  await page.keyboard.press('Enter')
  await wait(7000)
  await prefix('Escape')
  await wait(500)
  // A shell inside, printing the named colours.
  await prefix('t')
  await wait(500)
  await page.keyboard.press('s')
  await wait(1500)
  await type("printf '\\e[31mred \\e[32mgreen \\e[33myellow \\e[34mblue \\e[35mmagenta \\e[36mcyan \\e[90mgrey\\e[0m plain\\n'")
  await page.keyboard.press('Enter')
  await wait(600)
  await shot('night')

  // Settings → Theme (the row before the command key), one step right: Mono, saved at once.
  await prefix(',')
  await wait(400)
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown')
  await wait(300)
  await shot('settings')
  await page.keyboard.press('ArrowRight')
  await wait(400)
  await shot('settings-next')
  assert.equal(JSON.parse(readFileSync(`${HOME}/.yagura/config.json`, 'utf8')).theme, 'mono', '設定に保存')
  // Back to the screen in a light theme.
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowRight')
  await wait(300)
  assert.equal(JSON.parse(readFileSync(`${HOME}/.yagura/config.json`, 'utf8')).theme, 'paper')
  await page.keyboard.press('Escape')
  await wait(500)
  await shot('paper')

  await prefix('q')
  await wait(300)
  await page.keyboard.press('y')
  await wait(800)
  await type(`HOME=${HOME} YAGURA_SOCKET=${SOCK} ${BIN} kill`)
  await page.keyboard.press('Enter')
  await wait(1500)
}
