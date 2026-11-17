// The usage limits: the 5-hour window large, with the time left; the weekly ones small.
import { readlinkSync } from 'node:fs'
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'yagura', tabs: [['web']] }], {}, cwd)

/** The Mac's own zone: /usage writes times in it, and the app runs in it (not in a TZ this script was started with). */
const ZONE = readlinkSync('/etc/localtime').split('/zoneinfo/')[1]

/** "Nov 15 at 6:01pm (Asia/Tokyo)" for a time some minutes from now, as /usage words it. */
function resets(minutes) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
      .formatToParts(new Date(Date.now() + minutes * 60_000))
      .map((p) => [p.type, p.value]),
  )
  return `${parts.month} ${parts.day} at ${parts.hour}:${parts.minute}${parts.dayPeriod.toLowerCase()} (${ZONE})`
}

export default async ({ page, assert, shot, send, menu, wait }) => {
  const usage = async (pct) => {
    await send({ ev: 'usage', items: [
      { label: 'Current session', pct, resets: resets(72) },
      { label: 'Current week (all models)', pct: 21, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' },
      { label: 'Current week (Fable)', pct: 31, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' },
    ] })
  }
  await usage(45)
  await wait(300)
  const card = page.locator('.usage .session')
  assert.match(await card.innerText(), /5-hour limit\s*45\s*%/)
  assert.match(await card.innerText(), /1h 1[12]m left/, '残り時間')
  assert.equal(await page.locator('.usage .meter').count(), 2, '週の枠は小さく 2 行')
  assert.match(await card.getAttribute('title'), /Updated just now/, '最後に読んだ時刻')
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
