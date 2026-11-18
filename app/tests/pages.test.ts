// The pages of a preview, as tabs: the pane's url and title always follow the one shown.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addPage, closePage, currentPage, openPage, pagesOf, showPage, updatePage } from '../src/renderer/src/pages.ts'
import type { PagedPane } from '../src/renderer/src/pages.ts'

const pane = (url = 'http://localhost:3000/', title = 'App'): PagedPane => ({ url, title })
const urls = (p: PagedPane) => p.pages!.map((x) => x.url)

test('a pane from before there were tabs becomes one page of its own', () => {
  const p = pane()
  assert.deepEqual(pagesOf(p).map(({ url, title }) => ({ url, title })), [{ url: 'http://localhost:3000/', title: 'App' }])
  assert.equal(p.page, 0)
  // Asked again, it is the same page.
  const id = currentPage(p).id
  assert.equal(currentPage(p).id, id)
})

test('a shown index out of range (a bad save) falls back to the first page', () => {
  const p = pane()
  pagesOf(p)
  p.page = 7
  assert.equal(currentPage(p), p.pages![0])
})

test('a new tab opens right of the shown one, blank, and is shown', () => {
  const p = pane()
  addPage(p, 'http://b/')
  showPage(p, 0)
  addPage(p)
  assert.deepEqual(urls(p), ['http://localhost:3000/', '', 'http://b/'])
  assert.equal(p.page, 1)
  assert.equal(p.url, '')
  assert.equal(p.title, 'Preview')
})

test('showing a page puts its url and title on the pane', () => {
  const p = pane()
  addPage(p, 'http://b/')
  showPage(p, 0)
  assert.equal(p.url, 'http://localhost:3000/')
  assert.equal(p.title, 'App')
  showPage(p, 5)
  assert.equal(p.page, 0, 'no such page: nothing changes')
})

test('a page behind moving or renaming leaves the pane alone; the shown one carries the pane with it', () => {
  const p = pane()
  const b = addPage(p, 'http://b/')
  showPage(p, 0)
  updatePage(p, b.id, { url: 'http://b/next', title: 'B' })
  assert.equal(p.url, 'http://localhost:3000/')
  assert.equal(p.title, 'App')
  assert.deepEqual({ url: p.pages![1].url, title: p.pages![1].title }, { url: 'http://b/next', title: 'B' })
  updatePage(p, currentPage(p).id, { url: 'http://localhost:3000/x' })
  assert.equal(p.url, 'http://localhost:3000/x')
  updatePage(p, 'gone', { url: 'http://nowhere/' })
  assert.ok(!urls(p).includes('http://nowhere/'))
})

test('closing the shown page shows its right neighbour, or its left one at the end', () => {
  const p = pane('http://a/')
  addPage(p, 'http://b/')
  addPage(p, 'http://c/')
  showPage(p, 1)
  closePage(p, p.pages![1].id)
  assert.deepEqual(urls(p), ['http://a/', 'http://c/'])
  assert.equal(p.url, 'http://c/')
  closePage(p, p.pages![1].id)
  assert.equal(p.page, 0)
  assert.equal(p.url, 'http://a/')
})

test('closing a page behind keeps the same page shown', () => {
  const p = pane('http://a/')
  addPage(p, 'http://b/')
  addPage(p, 'http://c/')
  closePage(p, p.pages![0].id)
  assert.equal(p.page, 1)
  assert.equal(p.url, 'http://c/')
  closePage(p, p.pages![0].id)
  assert.equal(p.page, 0)
  assert.equal(p.url, 'http://c/')
})

test('the last page stays open', () => {
  const p = pane()
  closePage(p, currentPage(p).id)
  assert.equal(p.pages!.length, 1)
  assert.equal(p.url, 'http://localhost:3000/')
})

test('a page opened on its own keeps the others: a tab of its own, or the one already showing it', () => {
  const p = pane()
  assert.equal(openPage(p, '/b/plan.html'), false)
  assert.deepEqual(urls(p), ['http://localhost:3000/', '/b/plan.html'], '元のページはそのまま、新しいタブ')
  assert.equal(p.url, '/b/plan.html')
  showPage(p, 0)
  assert.equal(openPage(p, '/b/plan.html'), true, '同じものは既存のタブを出す（再読み込み用）')
  assert.deepEqual(urls(p), ['http://localhost:3000/', '/b/plan.html'])
  assert.equal(p.page, 1)
  updatePage(p, p.pages![1].id, { url: 'file:///b/plan.html' })
  assert.equal(openPage(p, '/b/plan.html'), true, '読み込み後の file:// でも同じページ')
  const blank = pane('', 'Preview')
  openPage(blank, '/b/x.html')
  assert.deepEqual(urls(blank), ['/b/x.html'], '空のページは使い回す')
})
