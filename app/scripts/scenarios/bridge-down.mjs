// A bridge that can't start (its packages not installed): the agent says why instead of
// "Starting…" for ever, and a message sent later is answered with the same reason.
import { mkdirSync, writeFileSync } from 'node:fs'
import { workspace as ws } from '../check.mjs'

const BROKEN = '/tmp/yagura-check/bridge-down-script/main.mjs'
mkdirSync('/tmp/yagura-check/bridge-down-script', { recursive: true })
writeFileSync(BROKEN, "import 'yagura-no-such-package'\n")

export const env = { YAGURA_BRIDGE: BROKEN }
export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, assert, wait, shot }) => {
  await wait(1500)
  const pane = page.locator('.agent').first()
  await page.locator('.tabbar .add').click()
  await page.keyboard.press('a')
  await wait(800)
  const fresh = page.locator('.agent:visible')
  assert.match(await fresh.innerText(), /couldn't load yagura-no-such-package\. Run npm install in bridge\//, '新しい agent に理由が出る')
  assert.doesNotMatch(await fresh.innerText(), /Starting Claude Code/)
  await shot('new-agent')

  // The restored one (dormant until written to) answers a message with the reason.
  await page.locator('.tabbar .tab').first().click()
  await wait(300)
  await pane.locator('textarea').fill('hello')
  await pane.locator('textarea').press('Enter')
  await wait(500)
  assert.match(await pane.innerText(), /couldn't load yagura-no-such-package/, '送っても理由が返る')
  assert.doesNotMatch(await pane.innerText(), /Thinking…/)
  await shot('sent')
}
