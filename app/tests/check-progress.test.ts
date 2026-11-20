// How far a run of the check scenarios has come, as the status bar shows it (src/shared/check-progress.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHECK_SHOWN_AFTER, progressText, readProgress } from '../src/shared/check-progress.ts'

const NOW = 1_800_000_000_000
const file = (o: object) => JSON.stringify({ pid: 7, startedAt: NOW - 20_000, endedAt: null, total: 49, done: 12, failed: [], running: ['tabs', 'team'], note: '', ...o })
const alive = () => true

test('a run under way: how many are done, which are running', () => {
  const p = readProgress(file({}), NOW, alive)!
  assert.deepEqual(progressText(p), { text: 'Check 12/49', tip: 'Running: tabs, team', state: 'running' })
  const f = readProgress(file({ failed: ['dialogs'] }), NOW, alive)!
  assert.deepEqual(progressText(f), { text: 'Check 12/49 · 1 failed', tip: 'Running: tabs, team\nFailed: dialogs', state: 'failed' })
  assert.equal(progressText(readProgress(file({ note: 'Skewed' }), NOW, alive)!).text, 'Skewed check 12/49')
})

test('a run that ended: its result, for a minute', () => {
  const ended = { endedAt: NOW - 5000, done: 49, running: [] }
  assert.deepEqual(progressText(readProgress(file(ended), NOW, alive)!), { text: 'Check passed · 49', tip: 'All 49 scenarios passed', state: 'passed' })
  assert.deepEqual(progressText(readProgress(file({ ...ended, failed: ['dialogs', 'tabs'] }), NOW, alive)!), { text: 'Check failed · 2 of 49', tip: 'Failed: dialogs, tabs', state: 'failed' })
  assert.equal(readProgress(file({ endedAt: NOW - CHECK_SHOWN_AFTER - 1 }), NOW, alive), null, '1 分たてば消える')
  assert.ok(readProgress(file({ endedAt: NOW - 5000 }), NOW, () => false), '終わった実行はプロセスが無くて当然')
})

test('nothing to show: no file, half a file, an empty run, a run whose process is gone', () => {
  assert.equal(readProgress(null, NOW, alive), null)
  assert.equal(readProgress('{"pid":7,"tot', NOW, alive), null)
  assert.equal(readProgress(file({ total: 0 }), NOW, alive), null)
  assert.equal(readProgress(file({}), NOW, () => false), null, '途中で止められた実行')
})
