// The usage limits as the sidebar and the agent panes word them. Times are local, as /usage gives them.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { level, limitText, rateLimitOf, resetDate, resetLabel, timeLeft, updatedText, usageName } from '../src/renderer/src/usage.ts'

/** 17 Nov 2026, 17:09 local. */
const NOW = new Date(2026, 10, 17, 17, 9).getTime()
const item = (resets: string | null, label = 'Current session') => ({ label, pct: 12, resets })

test('names, short', () => {
  assert.equal(usageName(item(null)), '5-hour')
  assert.equal(usageName(item(null, 'Current week (all models)')), 'Weekly')
  assert.equal(usageName(item(null, 'Current week (Fable)')), 'Weekly Fable')
  assert.equal(usageName(item(null, 'Something new')), 'Something new')
})

test('the reset time, read as local time', () => {
  assert.deepEqual(resetDate(item('Nov 17 at 8pm (Asia/Tokyo)'), NOW), new Date(2026, 10, 17, 20, 0))
  assert.deepEqual(resetDate(item('4:30am (Asia/Tokyo)'), NOW), new Date(2026, 10, 17, 4, 30), '日付なしは今日')
  assert.deepEqual(resetDate(item('Nov 20 at 12pm (UTC)'), NOW), new Date(2026, 10, 20, 12, 0), '正午は 12 時')
  assert.deepEqual(resetDate(item('Nov 20 at 12am (UTC)'), NOW), new Date(2026, 10, 20, 0, 0), '午前 0 時')
  assert.deepEqual(resetDate(item('Nov 20, 2027 at 1:59pm (UTC)'), NOW), new Date(2027, 10, 20, 13, 59))
  assert.equal(resetDate(item('soon'), NOW), null)
  assert.equal(resetDate(item(null), NOW), null)
})

test('a date in January seen in December is next year\'s', () => {
  const dec = new Date(2026, 11, 30, 10, 0).getTime()
  assert.deepEqual(resetDate(item('Jan 2 at 9am (Asia/Tokyo)'), dec), new Date(2027, 0, 2, 9, 0))
})

test('the reset as shown: the time alone today, with the day otherwise', () => {
  assert.equal(resetLabel(item('Nov 17 at 8pm (Asia/Tokyo)'), NOW), '8pm')
  assert.equal(resetLabel(item('Nov 20 at 10pm (Asia/Tokyo)'), NOW), 'Nov 20 10pm')
  assert.equal(resetLabel(item('8pm (Asia/Tokyo)'), NOW), '8pm')
  assert.equal(resetLabel(item(null), NOW), '')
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
  const at = new Date(2026, 10, 17, 18, 30).getTime()
  assert.deepEqual(rateLimitOf({ status: 'rejected', kind: 'five_hour', resetsAt: at / 1000 }), { status: 'rejected', kind: 'five_hour', resetsAt: at })
  assert.deepEqual(rateLimitOf({ resetsAt: at }), { status: 'allowed', kind: null, resetsAt: at })
  assert.deepEqual(rateLimitOf({ resetsAt: 'never' }), { status: 'allowed', kind: null, resetsAt: null })
  assert.equal(limitText({ status: 'rejected', kind: 'five_hour', resetsAt: at }, NOW), '5-hour limit reached · resets 6:30 PM')
  assert.equal(limitText({ status: 'allowed_warning', kind: 'seven_day', resetsAt: null }, NOW), 'Close to the weekly limit')
  assert.match(limitText({ status: 'allowed_warning', kind: 'mystery', resetsAt: at + 2 * 86_400_000 }, NOW), /^Close to the usage limit · resets Thu 6:30 PM$/)
})
