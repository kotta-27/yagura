// ⇧⌘G opens the changes on the right: as a tab of the tab's preview when there is one (the layout
// stays as it is, and the page behind stays the one agents act on), else split off to the right.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const PAGE = '<!doctype html><title>Shop</title><h1>Shop</h1>'

export const files = { 'page.html': PAGE, 'app.js': 'export const price = 100\n' }

export const workspace = (cwd) => {
  // Something to show: a repository with one file changed since its commit.
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'first')
  writeFileSync(join(cwd, 'app.js'), 'export const price = 120\nexport const tax = 0.1\n')
  const w = ws([{ name: 'shop', tabs: [['agent', 'web'], ['agent']] }], {}, cwd)
  for (const p of Object.values(w.panes)) if (p.type === 'web') p.url = `file://${cwd}/page.html`
  return w
}

export default async ({ page, menu, wait, assert, shot, saved, main }) => {
  const panes = () => page.locator('.pane:visible').count()
  const tabs = () => page.locator('.web .pages .page').allTextContents()
  const changesTab = page.locator('.web .changes-tab')
  const diff = page.locator('.web .changes .diff')

  // The agent has the focus; the preview is on its right.
  await menu('diff')
  await diff.waitFor()
  await page.locator('.web .changes', { hasText: 'app.js' }).waitFor()
  assert.equal(await panes(), 2, 'ペインは増えない')
  assert.deepEqual((await tabs()).map((t) => t.trim()), ['Shop', 'Changes'], 'プレビューのタブに Changes が並ぶ')
  assert.ok(await changesTab.evaluate((el) => el.classList.contains('on')), 'Changes が前に出る')
  assert.ok(await page.locator('.web > .body > .bar').evaluate((el) => el.inert), 'ページのバーは触れない')
  await shot('changes-tab')

  // The page is still the preview's: what agents and ⇧⌘P act on.
  let w = await saved()
  const web = Object.values(w.panes).find((p) => p.type === 'web')
  assert.ok(web.url.endsWith('page.html'), 'プレビューの URL はページのまま')
  assert.equal(w.panes[web.changes]?.host, web.id)

  // Back to the page, and ⇧⌘G brings the same Changes forward again (not a second one).
  await page.locator('.web .pages .page', { hasText: 'Shop' }).click()
  assert.ok(await diff.isHidden(), 'ページのタブで Changes が隠れる')
  assert.equal(await page.locator('.web > .body > .bar').evaluate((el) => el.inert), false)
  await menu('diff')
  await diff.waitFor()
  assert.equal(await changesTab.count(), 1, '2 つ目は作らない')

  // A comment written on a line goes to the agent beside the preview.
  await page.locator('.web .changes .diff').getByText('export const tax = 0.1').first().click()
  await wait(200)
  await shot('comment')

  // Kept across a reload of the window.
  await main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.reload())
  await page.waitForSelector('.sidebar')
  await diff.waitFor()
  assert.ok(await changesTab.evaluate((el) => el.classList.contains('on')), '再読み込み後も Changes のタブがある')

  // Closing it: the page comes back, and the tab strip goes (one page left).
  await changesTab.locator('.page-close').click()
  assert.equal(await page.locator('.web .pages').count(), 0, 'タブの列が消える')
  assert.ok(await page.locator('.web > .body > .bar').isVisible())
  w = await saved()
  assert.equal(Object.values(w.panes).filter((p) => p.type === 'diff').length, 0, '閉じた Changes は残らない')

  // A tab with no preview: split off to the right of the agent, as before.
  await menu('tab', 1)
  await wait(200)
  await menu('diff')
  await page.locator('.pane:visible .diff').waitFor()
  assert.equal(await panes(), 2, '右に割って開く')
  const [a, d] = await Promise.all([page.locator('.pane:visible', { has: page.locator('.agent') }).first().boundingBox(), page.locator('.pane:visible', { has: page.locator('.diff') }).boundingBox()])
  assert.ok(d.x > a.x, 'エージェントの右に出る')
  await shot('split')
}
