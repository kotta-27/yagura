// Folding the sidebar: nothing invisible keeps a drag region over the rail (the window server
// would take those clicks), in a window and in full screen.
export const visible = true

export default async ({ page, assert, shot, menu, main, wait }) => {
  await page.keyboard.press('Escape')
  /** Whether the open button's middle lies in a drag region: any element there (shown or not) with app-region: drag. */
  const dragged = () =>
    page.evaluate(() => {
      const b = document.querySelector('.rail > .btn').getBoundingClientRect()
      const x = b.left + b.width / 2
      const y = b.top + b.height / 2
      return [...document.querySelectorAll('*')].filter((el) => {
        const r = el.getBoundingClientRect()
        return getComputedStyle(el).webkitAppRegion === 'drag' && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
      }).map((el) => el.className)
    })
  for (const full of [false, true]) {
    if (full) {
      await main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(true))
      await wait(2500)
    }
    await menu('sidebar')
    await wait(400)
    assert.deepEqual(await dragged(), [], `${full ? '全画面' : 'ウィンドウ'}: 開くボタンの上にドラッグ領域がない`)
    await shot(full ? 'folded-full' : 'folded', { x: 0, y: 0, width: 200, height: 200 })
    await page.locator('.rail > .btn').first().click()
    await wait(400)
    assert.equal(await page.locator('.sidebar.folded').count(), 0, '開ける')
  }
  await main(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(false))
  await wait(2500)
}
