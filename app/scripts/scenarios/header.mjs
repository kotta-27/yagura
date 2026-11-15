// The sidebar's header, in a window and in full screen (which needs a window shown).
export const visible = true

const clip = { x: 0, y: 0, width: 420, height: 160 }

export default async ({ page, assert, shot, fullScreen }) => {
  await page.keyboard.press('Escape')
  const left = () => page.locator('.sidebar .full header .mark').evaluate((el) => el.getBoundingClientRect().left)
  const windowed = await left()
  await shot('window', clip)
  await fullScreen(true)
  await shot('fullscreen', clip)
  assert.ok((await left()) < windowed - 30, '全画面では信号機の分の余白を詰める')
  await fullScreen(false)
  assert.equal(await left(), windowed)
}
