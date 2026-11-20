// The status bar says how far a run of the check scenarios has come (an agent's or a verifier's, in the
// background): how many are done while it runs, with a bar; then its result; nothing once that is old or
// when the run was stopped half-way. The run is made up: this scenario writes the file a run would.
import { writeFileSync } from 'node:fs'
import { workspace as ws } from '../check.mjs'

const FILE = '/tmp/yagura-check/check-progress-made-up.json'
export const env = { YAGURA_CHECK_PROGRESS: FILE }
export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['web']] }], {}, cwd)

export default async ({ page, assert, shot, eventually }) => {
  const say = (o) => writeFileSync(FILE, JSON.stringify({ pid: process.pid, startedAt: Date.now() - 20_000, endedAt: null, total: 49, done: 0, failed: [], running: [], note: '', ...o }))
  const chip = page.locator('.status .check')
  const shown = (re) => eventually(async () => assert.match(await chip.innerText(), re))
  const bar = await page.locator('.status').boundingBox()
  const clip = { x: 0, y: bar.y - 6, width: bar.x + bar.width, height: bar.height + 6 }

  say({ done: 12, running: ['tabs', 'team'] })
  await shown(/^Check 12\/49$/)
  assert.equal(await chip.getAttribute('title'), 'Running: tabs, team')
  assert.ok(Math.abs((await chip.locator('progress').evaluate((el) => el.value)) - 12 / 49) < 0.001, '棒は進んだ割合')
  await shot('running', clip)

  say({ done: 30, running: ['zoom'], failed: ['dialogs'] })
  await shown(/^Check 30\/49 · 1 failed$/)
  assert.equal(await chip.evaluate((el) => el.classList.contains('failed')), true)
  await shot('running-failed', clip)

  say({ done: 49, endedAt: Date.now() })
  await shown(/^Check passed · 49$/)
  assert.equal(await chip.locator('progress').count(), 0, '終われば棒は消える')
  await shot('passed', clip)

  // An old result, and a run whose process is gone, show nothing.
  say({ done: 49, endedAt: Date.now() - 120_000 })
  await eventually(async () => assert.equal(await chip.count(), 0))
  say({ done: 5, pid: 2 ** 22 - 3 })
  await page.waitForTimeout(1300)
  assert.equal(await chip.count(), 0, '途中で止められた実行は出さない')
}
