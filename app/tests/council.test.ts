// A council's stances, what its members are told, how their answers are read and counted (bridge/src/council.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { grounded, openingPrompt, readOpinion, readReply, rebuttalPrompt, STANCES, systemPrompt, verdictOf } from '../../bridge/src/council.ts'
import type { Opinion } from '../../bridge/src/council.ts'

const op = (vote: Opinion['vote'], evidence = 'app/src/x.ts:10', condition = ''): Opinion => ({ vote, claim: 'c', reasons: [{ point: 'p', evidence }], condition })

test('three stances, each with a shape of its own', () => {
  assert.deepEqual(STANCES.map((s) => [s.id, s.shape]), [['cautious', 'round'], ['bold', 'spiky'], ['user', 'wavy']])
})

test('a member is told its stance, that evidence decides, and that it cannot change anything', () => {
  const p = systemPrompt(STANCES[0])
  assert.match(p, /Your stance: Cautious/)
  assert.match(p, /only votes that rest on something checkable are counted/)
  assert.match(p, /you cannot change anything/)
  assert.match(openingPrompt('Ship it?'), /Ship it\?[\s\S]*do not see theirs yet/)
})

test('the second round shows a member its own answer and the others, by id', () => {
  const p = rebuttalPrompt('Ship it?', STANCES[0], op('against'), [
    { stance: STANCES[1], opinion: op('for') },
    { stance: STANCES[2], opinion: op('conditional', '', 'the label is renamed') },
  ])
  assert.match(p, /Your first answer \(Cautious\):\nvote: against/)
  assert.match(p, /The answer of Bold \(id: bold\):\nvote: for/)
  assert.match(p, /vote: conditional \(if: the label is renamed\)/)
  assert.match(p, /\[no evidence given\]/, '根拠のない理由は、そうと分かるように渡す')
  assert.match(p, /change your vote/)
})

test('an answer is read safely: unknown votes and empty claims are no answer', () => {
  assert.equal(readOpinion(null), null)
  assert.equal(readOpinion({ vote: 'maybe', claim: 'x', reasons: [] }), null)
  assert.equal(readOpinion({ vote: 'for', claim: '  ', reasons: [] }), null)
  assert.deepEqual(readOpinion({ vote: 'for', claim: ' Yes ', reasons: [{ point: 'a', evidence: ' f.ts ' }, { point: '' }, 'junk'], condition: 'ignored for a plain yes' }), {
    vote: 'for',
    claim: 'Yes',
    reasons: [{ point: 'a', evidence: 'f.ts' }],
    condition: '',
  })
  assert.equal(readOpinion({ vote: 'conditional', claim: 'x', reasons: Array(9).fill({ point: 'p', evidence: '' }), condition: 'tests pass' })!.reasons.length, 4, '理由は 4 つまで')
})

test('a reply: whether it changed is read off the votes; rebuttals go to other members only', () => {
  const first = op('against')
  const r = readReply({ vote: 'for', claim: 'ok', reasons: [], condition: '', changed: false, rebuttals: [{ to: 'bold', point: 'x' }, { to: 'cautious', point: 'to itself' }, { to: 'nobody', point: 'y' }, { to: 'user', point: '' }] }, first, ['bold', 'user'])!
  assert.equal(r.changed, true, '「変えていない」と言っても、票が違えば変えた扱い')
  assert.deepEqual(r.rebuttals, [{ to: 'bold', point: 'x' }])
  assert.equal(readReply({ vote: 'against', claim: 'no', reasons: [], condition: '', changed: true, rebuttals: [] }, first, [])!.changed, false)
  assert.equal(readReply({}, first, []), null)
})

test('only votes that name something checkable are counted', () => {
  assert.equal(grounded(op('for')), true)
  assert.equal(grounded(op('for', '')), false)
  const v = verdictOf({ cautious: op('against'), bold: op('for', ''), user: op('for') })
  assert.deepEqual(v.tally, { for: 1, against: 1, conditional: 0 })
  assert.deepEqual(v.ungrounded, ['bold'])
  assert.equal(v.outcome, 'split', '根拠のない 1 票を除くと 1 対 1')
})

test('the outcome: for and conditional together against against', () => {
  assert.equal(verdictOf({ a: op('for'), b: op('for'), c: op('against') }).outcome, 'for')
  assert.equal(verdictOf({ a: op('against'), b: op('against'), c: op('for') }).outcome, 'against')
  const v = verdictOf({ a: op('conditional', 'f.ts', 'a test is added'), b: op('for'), c: op('against') })
  assert.equal(v.outcome, 'for')
  assert.deepEqual(v.conditions, [{ member: 'a', condition: 'a test is added' }])
  assert.equal(verdictOf({ a: op('for', ''), b: op('against', '') }).outcome, 'split', '誰も根拠を挙げなければ決まらない')
  assert.equal(verdictOf({}).outcome, 'split')
})
