// Moving panes around a tab and changing what a place shows.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

/** The tab's layout as a short string: "row(agent,web)". */
async function shape(page) {
  return page.evaluate(() => {
    const slots = [...document.querySelectorAll('.tab-area:not([style*="none"]) .slot')]
    return slots.map((el) => ({ kind: el.querySelector('header .title')?.textContent?.trim(), x: Math.round(parseFloat(el.style.left)), y: Math.round(parseFloat(el.style.top)), w: Math.round(parseFloat(el.style.width)), h: Math.round(parseFloat(el.style.height)) }))
  })
}
const where = (list, kind) => list.find((p) => p.kind === kind)

export default async ({ page, assert, shot, saved, wait, menu }) => {
  const title = (kind) => page.locator('.title', { hasText: new RegExp(`^${kind}$`) })
  const header = (kind) => page.locator('.slot header', { has: title(kind) })
  const slot = (kind) => page.locator('.slot', { has: page.locator('header', { has: title(kind) }) })

  /** Drags a pane's header to a point given as fractions of another pane's box. */
  async function drag(kind, onto, fx, fy, label) {
    const from = await header(kind).locator('.title').boundingBox()
    const to = await slot(onto).boundingBox()
    await page.mouse.move(from.x + 10, from.y + 5)
    await page.mouse.down()
    const x = to.x + to.width * fx
    const y = to.y + to.height * fy
    await page.mouse.move(x, y, { steps: 8 })
    if (label) {
      await wait(150)
      await shot(label)
    }
    await page.mouse.up()
    await wait(150)
  }

  let s = await shape(page)
  assert.ok(where(s, 'Preview').x > where(s, 'Agent').x, 'はじめは左右')

  // Onto the lower edge of the agent: the page goes below it.
  await drag('Preview', 'Agent', 0.5, 0.92, 'drag-down')
  s = await shape(page)
  assert.ok(where(s, 'Preview').y > where(s, 'Agent').y && where(s, 'Preview').w === where(s, 'Agent').w, '下に置く')

  // Onto the middle: the two change places.
  await drag('Preview', 'Agent', 0.5, 0.5, 'drag-swap')
  s = await shape(page)
  assert.ok(where(s, 'Preview').y < where(s, 'Agent').y, '入れ替える')

  // ⇧⌥⌘→: with no pane to its right, it goes to the right edge of the tab.
  await header('Preview').click()
  await menu('move', 'right')
  await wait(150)
  s = await shape(page)
  assert.ok(where(s, 'Preview').x > where(s, 'Agent').x && where(s, 'Preview').h === where(s, 'Agent').h, 'キーで右端へ')
  await menu('move', 'left')
  await wait(150)
  s = await shape(page)
  assert.ok(where(s, 'Preview').x < where(s, 'Agent').x, 'キーで左の隣と入れ替え')

  // What a place shows: the page becomes the changes, in the same place.
  await header('Preview').locator('.kinds').click()
  await wait(150)
  await shot('kinds-menu')
  await page.locator('[popover]:popover-open .item', { hasText: 'Changes' }).click()
  await wait(200)
  s = await shape(page)
  assert.ok(where(s, 'Changes'), '変更になった')
  assert.ok(!where(s, 'Preview'), 'プレビューは消えた')
  assert.ok(where(s, 'Changes').x < where(s, 'Agent').x, 'プレビューのいた左に出る')

  // Changing a conversation asks first.
  await header('Agent').locator('.kinds').click()
  await page.locator('[popover]:popover-open .item', { hasText: 'Preview' }).click()
  await wait(250)
  assert.ok(await page.locator('dialog[open]').count(), '会話があると確認が出る')
  await page.keyboard.press('n')
  await wait(200)
  assert.ok(where(await shape(page), 'Agent'), 'やめると残る')

  // Out into a tab of its own.
  await header('Changes').locator('.kinds').click()
  await page.locator('[popover]:popover-open .item', { hasText: 'new tab' }).click()
  await wait(200)
  const w = await saved()
  assert.equal(w.spaces[0].tabs.length, 2, '新しいタブができた')
  assert.ok('pane' in w.spaces[0].tabs[1].layout)
  assert.ok('pane' in w.spaces[0].tabs[0].layout, '元のタブは 1 つだけ')
}
