// What a repository's own tools say about a working folder (files in <folder>/.yagura/status/, the contract
// in src/shared/status.ts) is shown where the person looks: the status bar says where the folder stands in
// its gates, the sidebar says which space waits for them, and what an item points to opens in the one pane
// beside the conversation. The files are written here as a repository's tools would write them.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const files = { 'review.html': '<!doctype html><title>Review</title><h1 id="r">Self-review: 2 rounds</h1>' }
export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }, { name: 'other', cwd: `${cwd}-other`, tabs: [['shell']] }], {}, cwd)

export default async ({ page, assert, shot, eventually, cwd, main }) => {
  const dir = join(cwd, '.yagura', 'status')
  mkdirSync(dir, { recursive: true })
  // Another working folder beside this one (as a worktree is): what is said here is not about it.
  mkdirSync(`${cwd}-other`, { recursive: true })
  const say = (id, o) => writeFileSync(join(dir, `${id}.json`), typeof o === 'string' ? o : JSON.stringify({ version: 1, ...o }))
  const chips = () => page.locator('.status .check').evaluateAll((els) => els.map((el) => [el.textContent.trim(), [...el.classList].find((c) => ['waiting', 'failed', 'running', 'passed', 'stale'].includes(c))]))
  const shown = (want) => eventually(async () => assert.deepEqual(await chips(), want))
  const bar = await page.locator('.status').boundingBox()
  const clip = { x: 0, y: bar.y - 6, width: bar.x + bar.width, height: bar.height + 6 }

  // The frozen pane kinds (Team, Council) are offered in no menu.
  const kinds = await page.locator('.pane:visible [id^="kinds-"]').first().locator('.item').evaluateAll((els) => els.map((el) => el.textContent.trim()))
  assert.deepEqual(kinds, ['Agent', 'Terminal', 'Preview', 'Changes', 'Move to new tab'])

  // Nothing written: the folder takes no part, and nothing is shown.
  assert.deepEqual(await chips(), [])

  // A check under way and a review that passed.
  say('check', { label: 'Check', state: 'running', progress: { done: 12, total: 49 }, pid: process.pid })
  say('self-review', { label: 'Self-review', state: 'passed', detail: '2 rounds', open: 'review.html' })
  await shown([['Check 12/49', 'running'], ['Self-review passed · 2 rounds', 'passed']])
  assert.ok(Math.abs((await page.locator('.status .check progress').evaluate((el) => el.value)) - 12 / 49) < 0.001)
  await shot('running', clip)

  // The review asks the person something: it comes first, and the space says so in the sidebar.
  say('self-review', { label: 'Self-review', state: 'passed', detail: '2 rounds', needs: 'Confirm: is the retry limit right?', open: 'review.html' })
  await shown([['Self-review passed · needs you · 2 rounds', 'waiting'], ['Check 12/49', 'running']])
  const badge = page.locator('.space', { hasText: 'demo' }).locator('.badge.needs')
  assert.match(await badge.innerText(), /Needs you 1/)
  assert.equal(await badge.getAttribute('title'), 'Self-review: Confirm: is the retry limit right?')
  assert.equal(await page.locator('.space', { hasText: 'other' }).locator('.badge.needs').count(), 0, '別のフォルダのスペースには出ない')
  await shot('needs-you')

  // Reply puts what is asked into the agent's input, and goes there to answer.
  await page.locator('.status .reply').click()
  const input = page.locator('.pane.focus textarea:visible').first()
  await eventually(async () => assert.equal(await input.inputValue(), '> Self-review: Confirm: is the retry limit right?\n'))
  assert.equal(await input.evaluate((el) => el === document.activeElement), true, '入力欄に移る')
  await page.locator('.status .reply').click()
  assert.equal(await input.inputValue(), '> Self-review: Confirm: is the retry limit right?\n', '二度押しても重ねない')
  await input.fill('')

  // What it points to opens in the pane beside the conversation, not in a new one.
  const panes = () => page.locator('.pane:visible').count()
  const before = await panes()
  await page.locator('.status .check.waiting').click()
  const heading = () => main(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === 'webview')?.executeJavaScript('document.querySelector("#r")?.textContent ?? ""'))
  await eventually(async () => assert.equal(await heading(), 'Self-review: 2 rounds'))
  assert.equal(await panes(), before, '右のペインは 1 つのまま')

  // A file that cannot be read is said to be so; one past its time, or whose run is gone, is not shown.
  say('check', '{"version":1,"lab')
  say('self-review', { label: 'Self-review', state: 'passed', until: Date.now() - 1000 })
  await shown([['check: unreadable', 'failed']])
  assert.equal(await page.locator('.status .check').getAttribute('title'), '.yagura/status/check.json: Not JSON')
  say('check', { label: 'Check', state: 'running', pid: 2 ** 22 - 3 })
  await shown([])

  // A result about a commit the folder has moved on from is out of date, and no longer asks for anything.
  const git = (...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).trim()
  git('init', '-q')
  git('add', 'review.html')
  git('commit', '-q', '-m', 'one')
  rmSync(join(dir, 'check.json'))
  say('self-review', { label: 'Self-review', state: 'passed', head: git('rev-parse', 'HEAD'), needs: 'Confirm X' })
  await shown([['Self-review passed · needs you', 'waiting']])
  git('commit', '-q', '--allow-empty', '-m', 'two')
  await page.waitForTimeout(3500)
  await shown([['Self-review out of date', 'stale']])
  assert.equal(await badge.count(), 0, '古い結果は人を待たない')
  await shot('stale', clip)
}
