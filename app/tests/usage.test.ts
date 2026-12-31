// The usage limits as the sidebar and the agent panes word them. /usage gives times in a zone it names; the
// expectations are moments (UTC), so they hold whatever zone the tests run in.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseUsage } from '../../bridge/src/usage.ts'
import { level, limitText, rateLimitOf, resetDate, resetLabel, timeLeft, updatedText, usageName, zoneOf } from '../src/renderer/src/usage.ts'

/** 17 Nov 2026, 17:09 in Tokyo (UTC+9). */
const NOW = Date.UTC(2026, 10, 17, 8, 9)
const item = (resets: string | null, label = 'Current session') => ({ label, pct: 12, resets })

test('names, short', () => {
  assert.equal(usageName(item(null)), '5-hour')
  assert.equal(usageName(item(null, 'Current week (all models)')), 'Weekly')
  assert.equal(usageName(item(null, 'Current week (Fable)')), 'Weekly Fable')
  assert.equal(usageName(item(null, 'Something new')), 'Something new')
})

test('the reset time, read in the zone /usage names', () => {
  assert.deepEqual(resetDate(item('Nov 17 at 8pm (Asia/Tokyo)'), NOW), new Date(Date.UTC(2026, 10, 17, 11, 0)))
  assert.deepEqual(resetDate(item('4:30am (Asia/Tokyo)'), NOW), new Date(Date.UTC(2026, 10, 16, 19, 30)), '日付なしは、その時間帯での今日')
  assert.deepEqual(resetDate(item('Nov 20 at 12pm (UTC)'), NOW), new Date(Date.UTC(2026, 10, 20, 12, 0)), '正午は 12 時')
  assert.deepEqual(resetDate(item('Nov 20 at 12am (UTC)'), NOW), new Date(Date.UTC(2026, 10, 20, 0, 0)), '午前 0 時')
  assert.deepEqual(resetDate(item('Nov 20, 2027 at 1:59pm (UTC)'), NOW), new Date(Date.UTC(2027, 10, 20, 13, 59)))
  assert.equal(resetDate(item('soon'), NOW), null)
  assert.equal(resetDate(item(null), NOW), null)
})

test('the same reset from another zone than the app runs in is the same moment', () => {
  // 8pm in Tokyo is 1am in Honolulu (UTC-10): the app started there still counts down to the right moment.
  assert.deepEqual(resetDate(item('Nov 17 at 1am (Pacific/Honolulu)'), NOW), new Date(Date.UTC(2026, 10, 17, 11, 0)))
  assert.equal(timeLeft(item('Nov 17 at 1am (Pacific/Honolulu)'), NOW), '2h 51m')
  // "Today" is the named zone's: at 08:09 UTC it is still the 16th in Honolulu.
  assert.deepEqual(resetDate(item('10pm (Pacific/Honolulu)'), NOW), new Date(Date.UTC(2026, 10, 17, 8, 0)))
  // Across daylight saving: New York is UTC-4 in July, UTC-5 in November.
  assert.deepEqual(resetDate(item('Jul 4, 2027 at 9am (America/New_York)'), NOW), new Date(Date.UTC(2027, 6, 4, 13, 0)))
  assert.deepEqual(resetDate(item('Nov 20 at 9am (America/New_York)'), NOW), new Date(Date.UTC(2026, 10, 20, 14, 0)))
})

test('a zone that is not named, or not known, falls back to local time', () => {
  assert.equal(zoneOf('Nov 17 at 8pm (Asia/Tokyo)'), 'Asia/Tokyo')
  assert.equal(zoneOf('Nov 17 at 8pm'), null)
  assert.equal(zoneOf('Nov 17 at 8pm (Mars/Olympus)'), null)
  const local = new Date(NOW)
  assert.deepEqual(resetDate(item('Nov 17 at 8pm (Mars/Olympus)'), NOW), new Date(local.getFullYear(), 10, 17, 20, 0))
  assert.deepEqual(resetDate(item('Nov 17 at 8pm'), NOW), new Date(local.getFullYear(), 10, 17, 20, 0))
})

test('a date in January seen in December is next year\'s', () => {
  const dec = Date.UTC(2026, 11, 30, 1, 0)
  assert.deepEqual(resetDate(item('Jan 2 at 9am (Asia/Tokyo)'), dec), new Date(Date.UTC(2027, 0, 2, 0, 0)))
})

test('the reset as shown: the time alone today, with the day otherwise', () => {
  assert.equal(resetLabel(item('Nov 17 at 8pm (Asia/Tokyo)'), NOW), '8pm')
  assert.equal(resetLabel(item('Nov 20 at 10pm (Asia/Tokyo)'), NOW), 'Nov 20 10pm')
  assert.equal(resetLabel(item('8pm (Asia/Tokyo)'), NOW), '8pm')
  assert.equal(resetLabel(item('Jan 1, 2027 at 2pm (Asia/Tokyo)'), NOW), 'Jan 1 2pm', '年は出さない')
  assert.equal(resetLabel(item(null), NOW), '')
  assert.equal(resetLabel(item('Nov 16 at 10pm (Pacific/Honolulu)'), NOW), '10pm', 'その時間帯での今日なら時刻だけ')
})

test('time left, long and short; nothing once past', () => {
  const r = item('Nov 17 at 8pm (Asia/Tokyo)')
  assert.equal(timeLeft(r, NOW), '2h 51m')
  assert.equal(timeLeft(r, NOW, true), '2:51')
  assert.equal(timeLeft(item('Nov 17 at 6pm (Asia/Tokyo)'), NOW), '51m')
  assert.equal(timeLeft(item('Nov 17 at 7:09pm (Asia/Tokyo)'), NOW), '2h')
  assert.equal(timeLeft(item('Nov 17 at 5pm (Asia/Tokyo)'), NOW), '')
})

test('colour by how full, and how old the figures are', () => {
  assert.deepEqual([level(59), level(60), level(84), level(85)], ['low', 'mid', 'mid', 'high'])
  assert.equal(updatedText(null, NOW), '')
  assert.equal(updatedText(NOW - 5_000, NOW), 'Updated just now')
  assert.equal(updatedText(NOW - 75_000, NOW), 'Updated 1m 15s ago')
})

test('a limit nearing or reached, in a line; its reset time in ms whatever unit it came in', () => {
  // A rate limit's reset comes as a moment, shown in the app's own zone: this test is in local time.
  const now = new Date(2026, 10, 17, 17, 9).getTime()
  const at = new Date(2026, 10, 17, 18, 30).getTime()
  assert.deepEqual(rateLimitOf({ status: 'rejected', kind: 'five_hour', resetsAt: at / 1000 }), { status: 'rejected', kind: 'five_hour', resetsAt: at })
  assert.deepEqual(rateLimitOf({ resetsAt: at }), { status: 'allowed', kind: null, resetsAt: at })
  assert.deepEqual(rateLimitOf({ resetsAt: 'never' }), { status: 'allowed', kind: null, resetsAt: null })
  assert.equal(limitText({ status: 'rejected', kind: 'five_hour', resetsAt: at }, now), '5-hour limit reached · resets 6:30 PM')
  assert.equal(limitText({ status: 'allowed_warning', kind: 'seven_day', resetsAt: null }, now), 'Close to the weekly limit')
  assert.match(limitText({ status: 'allowed_warning', kind: 'mystery', resetsAt: at + 2 * 86_400_000 }, now), /^Close to the usage limit · resets Thu 6:30 PM$/)
})

test('/usage is read whatever else its lines say', () => {
  const now = `You are currently using your subscription to power your Claude Code usage

Current session: 5% used · 17m of 5h · resets Dec 31 at 10:10pm (Asia/Tokyo)
Current week (all models): 4% used · day 7 of 7 · resets Jan 1, 2027 at 2pm (Asia/Tokyo)
Current week (Fable): 0% used

What's contributing to your limits usage?`
  assert.deepEqual(parseUsage(now), [
    { label: 'Current session', pct: 5, resets: 'Dec 31 at 10:10pm (Asia/Tokyo)' },
    { label: 'Current week (all models)', pct: 4, resets: 'Jan 1, 2027 at 2pm (Asia/Tokyo)' },
    { label: 'Current week (Fable)', pct: 0, resets: null },
  ])
  // As it was worded before.
  assert.deepEqual(parseUsage('Current session: 34% used · resets Nov 17 at 8pm (Asia/Tokyo)'), [{ label: 'Current session', pct: 34, resets: 'Nov 17 at 8pm (Asia/Tokyo)' }])
  assert.deepEqual(parseUsage('Nothing to say'), [])
})
