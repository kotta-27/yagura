// What a repository's tools say about a working folder, as yagura reads and words it (src/shared/status.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { byUrgency, lookOf, needsPerson, readStatus, statusText } from '../src/shared/status.ts'

const file = (o: object) => JSON.stringify({ version: 1, label: 'Self-review', state: 'passed', ...o })
const read = (o: object, head: string | null = 'abc', alive = () => true) => readStatus('self-review', file(o), head, alive)

test('the least a file says: a label and a state', () => {
  const i = read({})!
  assert.deepEqual([i.label, i.state, i.detail, i.needs, i.progress, i.stale, i.error], ['Self-review', 'passed', '', '', null, false, ''])
  assert.deepEqual(statusText(i), { text: 'Self-review passed', tip: '' })
})

test('a run under way: its progress; gone without a word, it is not shown', () => {
  const i = read({ label: 'Check', state: 'running', progress: { done: 12, total: 49 }, pid: 7, detail: '1 failed' })!
  assert.equal(statusText(i).text, 'Check 12/49 · 1 failed')
  assert.equal(lookOf(i), 'running')
  assert.equal(read({ state: 'running', pid: 7 }, 'abc', () => false), null, 'プロセスが消えた実行')
  assert.equal(statusText(read({ state: 'running' })!).text, 'Self-review running', '進み具合なしでもよい')
  assert.deepEqual(read({ state: 'running', progress: { done: 99, total: 10 } })!.progress, { done: 10, total: 10 })
})

test('what asks for the person: waiting, or anything that says what it needs', () => {
  const w = read({ state: 'waiting', needs: 'Approve the migration window' })!
  assert.equal(needsPerson(w), true)
  assert.deepEqual(statusText(w), { text: 'Self-review needs you', tip: 'Approve the migration window' })
  const p = read({ needs: 'Confirm: is the retry limit right?', detail: '2 rounds', open: 'tmp/review.md' })!
  assert.equal(lookOf(p), 'waiting', '合格でも、確認してほしい点があれば人待ち')
  assert.deepEqual(statusText(p), { text: 'Self-review passed · needs you · 2 rounds', tip: 'Confirm: is the retry limit right?\n2 rounds\nClick to open' })
  assert.equal(read({ state: 'idle' }), null, '言うことのない idle は出さない')
  assert.equal(statusText(read({ state: 'idle', needs: 'Pick a base branch' })!).text, 'Self-review needs you')
})

test('a result about another commit is out of date, and asks for nothing', () => {
  const i = read({ head: 'old', needs: 'Confirm X' })!
  assert.equal(i.stale, true)
  assert.equal(needsPerson(i), false)
  assert.equal(lookOf(i), 'stale')
  assert.equal(statusText(i).text, 'Self-review out of date')
  assert.equal(read({ head: 'abc' })!.stale, false)
  assert.equal(read({ head: 'old' }, null)!.stale, false, 'いまのコミットが分からなければ古いとは言わない')
})

test('a result that says until when it holds is not shown after', () => {
  const raw = file({ label: 'Check', until: 2000 })
  assert.ok(readStatus('check', raw, null, () => true, 1999))
  assert.equal(readStatus('check', raw, null, () => true, 2001), null)
})

test('a file that cannot be read is shown as such, with why', () => {
  const why = (raw: string) => readStatus('ci', raw, null, () => true)!
  assert.equal(why('{"version":1,"la').error, 'Not JSON')
  assert.equal(why('[]').error, 'Not a JSON object')
  assert.match(why('{"label":"x","state":"passed"}').error, /Version missing/)
  assert.match(why(file({ version: 2 })).error, /Version 2: this yagura reads version 1/)
  assert.equal(why(file({ label: ' ' })).error, 'No label')
  assert.match(why(file({ state: 'done' })).error, /Unknown state "done": one of running, waiting, passed, failed, idle/)
  assert.deepEqual(statusText(why('nope')), { text: 'ci: unreadable', tip: '.yagura/status/ci.json: Not JSON' })
  assert.equal(lookOf(why('nope')), 'failed')
})

test('the most pressing first: what waits for the person, then failures, runs, results, old results', () => {
  const items = [read({ label: 'D', head: 'old' })!, read({ label: 'C' })!, read({ label: 'B', state: 'running' })!, read({ label: 'A', state: 'failed' })!, read({ label: 'Z', state: 'waiting' })!]
  assert.deepEqual(byUrgency(items).map((i) => i.label), ['Z', 'A', 'B', 'C', 'D'])
})
