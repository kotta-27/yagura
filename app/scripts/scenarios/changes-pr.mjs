// Changes › Pull request: what a pull request from this branch would show — its commits since it
// left origin's default branch, not what that branch gained since, and not what is uncommitted.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const files = { 'app.js': 'export const price = 100\n', 'README.md': '# Shop\n' }

export const workspace = (cwd) => {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' })
  const origin = mkdtempSync(join(tmpdir(), 'yagura-origin-'))
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-qm', 'first')
  git('remote', 'add', 'origin', origin)
  git('push', '-q', '-u', 'origin', 'main')
  git('remote', 'set-head', 'origin', 'main')
  // The base moves on after the branch left it: that change is not the branch's.
  git('switch', '-q', '-c', 'feature')
  writeFileSync(join(cwd, 'app.js'), 'export const price = 120\nexport const tax = 0.1\n')
  git('commit', '-qam', 'raise the price')
  writeFileSync(join(cwd, 'cart.js'), 'export const cart = []\n')
  git('add', 'cart.js')
  git('commit', '-qm', 'add a cart')
  git('switch', '-q', 'main')
  writeFileSync(join(cwd, 'README.md'), '# Shop\n\nChanged on main.\n')
  git('commit', '-qam', 'main moves on')
  git('push', '-q', 'origin', 'main')
  git('switch', '-q', 'feature')
  // Not committed: shown under Uncommitted, not here.
  writeFileSync(join(cwd, 'draft.txt'), 'not yet\n')
  return ws([{ name: 'shop', tabs: [['diff']] }], {}, cwd)
}

export default async ({ page, wait, shot, assert }) => {
  const pane = page.locator('.pane:visible')
  await pane.locator('.diff .file').first().waitFor()
  await pane.locator('.scope', { hasText: 'Pull request' }).click()
  await pane.locator('.about', { hasText: 'Against origin/main' }).waitFor()
  await wait(400)
  const names = (await pane.locator('.diff .file > header').allTextContents()).join(' ')
  assert.ok(names.includes('app.js') && names.includes('cart.js'), `ブランチのコミットが出る (${names})`)
  assert.ok(!names.includes('README.md'), 'main が後から変えたものは出ない')
  assert.ok(!names.includes('draft.txt'), 'コミットしていないものは出ない')
  const about = await pane.locator('.about').textContent()
  assert.match(about, /2 commits ahead · 1 commit behind/, about)
  await shot('pull-request')
}
