// The usage limits: the 5-hour window large, with the time left; the weekly ones small.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'yagura', tabs: [['web']] }], {}, cwd)

/** "Nov 15 at 6:01pm (Asia/Tokyo)" for a time some minutes from now, as /usage words it. */
function resets(minutes) {
  const d = new Date(Date.now() + minutes * 60_000)
  const mon = d.toLocaleString('en-US', { month: 'short' })
  const h = d.getHours() % 12 || 12
  return `${mon} ${d.getDate()} at ${h}:${String(d.getMinutes()).padStart(2, '0')}${d.getHours() < 12 ? 'am' : 'pm'} (Asia/Tokyo)`
}

export default async ({ page, assert, shot, send, menu, wait }) => {
  // The instance's bridge fetches the real figures as it starts; they may come after ours. Say
  // ours again until they stick.
  const usage = async (pct) => {
    for (let i = 0; i < 30; i++) {
      await say(pct)
      await wait(200)
      if ((await page.locator('.usage .session .big, .rail .ring span').first().innerText().catch(() => '')).startsWith(String(pct))) {
        await wait(1500)
        await say(pct)
        return
      }
    }
  }
  const say = (pct) =>
    send({ ev: 'usage', items: [
      { label: 'Current session', pct, resets: resets(72) },
      { label: 'Current week (all models)', pct: 21, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' },
      { label: 'Current week (Fable)', pct: 31, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' },
    ] })
  await usage(45)
  await wait(300)
  const card = page.locator('.usage .session')
  assert.match(await card.innerText(), /5-hour limit\s*45\s*%/)
  assert.match(await card.innerText(), /1h 1[12]m left/, '残り時間')
  assert.equal(await page.locator('.usage .meter').count(), 2, '週の枠は小さく 2 行')
  await shot('open', { x: 0, y: 620, width: 320, height: 330 })

  await usage(91)
  await wait(300)
  assert.equal(await card.evaluate((el) => el.classList.contains('high')), true, '多いと赤')
  await shot('open-high', { x: 0, y: 620, width: 320, height: 330 })

  await menu('sidebar')
  await wait(500)
  const ring = page.locator('.rail .ring')
  assert.equal((await ring.innerText()).trim(), '91')
  assert.match(await page.locator('.rail .ring-left').innerText(), /^1:1[12]$/)
  assert.equal(await page.locator('.rail .gauge').count(), 2)
  await shot('folded', { x: 0, y: 0, width: 120, height: 940 })
}
