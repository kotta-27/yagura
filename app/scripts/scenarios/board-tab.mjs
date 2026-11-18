// A whiteboard opens in a page tab of its own in the preview, leaving the page that was there;
// drawn again, the same tab comes forward.
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)
export const files = { 'site/index.html': '<title>App</title><h1>The app</h1>', 'boards/plan.html': '<title>Plan</title><h1>Plan board</h1>' }

export default async ({ page, assert, send, wait, cwd, shot }) => {
  const tabs = () => page.locator('.web:visible .pages .page').count()
  await send({ ev: 'preview', url: join(cwd, 'site/index.html'), width: null })
  await wait(800)
  assert.equal(await tabs(), 0, 'ふつうのプレビューは今のページに出す')

  await send({ ev: 'preview', url: join(cwd, 'boards/plan.html'), width: null, board: true })
  await wait(800)
  assert.equal(await tabs(), 2, 'ボードは別タブ')
  assert.ok(await page.locator('.web:visible .pages .page').first().getAttribute('title').then((t) => t.endsWith('site/index.html')), '元のページは残る')
  assert.match(await page.locator('.web:visible .pages .page.on').getAttribute('title'), /plan\.html$/)
  await shot('board-tab')

  await page.locator('.web:visible .pages .page').first().click()
  await send({ ev: 'preview', url: join(cwd, 'boards/plan.html'), width: null, board: true })
  await wait(500)
  assert.equal(await tabs(), 2, '描き直しても増えない')
  assert.match(await page.locator('.web:visible .pages .page.on').getAttribute('title'), /plan\.html$/, 'そのタブが前に出る')
}
