// The Council pane: a question put to three members with a stance each. They answer alone, then answer each
// other (one changes its vote, two rebut), and the votes are counted: a vote that names nothing checkable is
// left out. Each member is a flat shape of its own that reaches out to the member it rebuts.
// The members' answers are made up; nothing is sent to Claude.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['council']] }], { folded: true }, cwd)

const MEMBERS = [{ id: 'cautious', name: 'Cautious', shape: 'round' }, { id: 'bold', name: 'Bold', shape: 'spiky' }, { id: 'user', name: "User's side", shape: 'wavy' }]
const QUESTION = 'Team ペインをブロックの町にしたまま出してよい？'
const FIRST = {
  cautious: { vote: 'against', claim: '名札が家の看板を隠す問題が残っているので、まだ出すべきでない。', reasons: [{ point: '名札と吹き出しを町の上に重ねる作りで、位置が家と競合する。', evidence: 'app/src/renderer/src/components/TeamPane.vue:93' }, { point: '区画が 6 つ以上のときの見え方を誰も見ていない。', evidence: 'app/scripts/scenarios/team.mjs' }], condition: '' },
  bold: { vote: 'for', claim: '誰が何をしているかが一目で分かる価値は、細かな重なりより大きい。', reasons: [{ point: '編集のぶつかりが赤いブロックで見える。', evidence: 'app/src/renderer/src/team.ts:112' }], condition: '' },
  user: { vote: 'for', claim: '楽しいので使いたくなると思う。', reasons: [{ point: '見た目がよい。', evidence: '' }], condition: '' },
}
const FINAL = {
  cautious: { vote: 'conditional', claim: '名札を足元に移す修正が入ったので、区画が増えたときの確認を足すなら賛成。', reasons: [{ point: '看板の中心に名札がかからないことをシナリオが確かめている。', evidence: 'app/scripts/scenarios/team.mjs:82' }], condition: '区画 6 つ以上のシナリオを足す', changed: true, rebuttals: [{ to: 'user', point: '「見た目がよい」は確かめられる根拠ではない。どの画面のどこが分かりやすいのかを挙げてほしい。' }] },
  bold: { vote: 'for', claim: '出してから直せばよい。画面側だけの変更で、戻すのも容易。', reasons: [{ point: 'Team は新しいペインの種類で、既存のペインに手を入れていない。', evidence: 'app/src/renderer/src/store.ts:15' }], condition: '', changed: false, rebuttals: [{ to: 'cautious', point: '区画 6 つは今の使い方（1 スペースに数エージェント）ではまず起きない。出すのを止める理由にはならない。' }] },
  user: { vote: 'for', claim: '承認待ちが「!」で分かるのは助かる。', reasons: [{ point: '承認待ちが一目で分かる。', evidence: '' }], condition: '', changed: false, rebuttals: [] },
}

/** Sends a whole council (also used by `npm run sandbox -- council`). */
export async function setup({ send, ws: w }, upTo = 'verdict') {
  const id = Object.values(w.panes).find((p) => p.type === 'council').id
  const tell = (e) => send({ ev: 'council', id, ...e })
  await tell({ at: 'start', question: QUESTION, members: MEMBERS })
  for (const m of MEMBERS) await tell({ at: 'opening', member: m.id, state: 'thinking' })
  await tell({ at: 'reading', member: 'cautious', tool: 'Read', what: 'app/src/renderer/src/components/TeamPane.vue' })
  await tell({ at: 'opening', member: 'bold', state: 'said', opinion: FIRST.bold })
  if (upTo === 'opening') return id
  for (const m of ['cautious', 'user']) await tell({ at: 'opening', member: m, state: 'said', opinion: FIRST[m] })
  for (const m of MEMBERS) await tell({ at: 'rebuttal', member: m.id, state: 'thinking' })
  for (const m of MEMBERS) await tell({ at: 'rebuttal', member: m.id, state: 'said', opinion: FINAL[m.id] })
  await tell({ at: 'verdict', sat: 3, verdict: { outcome: 'for', tally: { for: 1, against: 0, conditional: 1 }, ungrounded: ['user'], conditions: [{ member: 'cautious', condition: '区画 6 つ以上のシナリオを足す' }] } })
  return id
}

export default async (t) => {
  const { page, assert, shot, wait, saved } = t
  const pane = page.locator('.council:visible')
  assert.match(await pane.locator('.empty').innerText(), /Three members, each with a stance of its own/)
  assert.equal(await pane.locator('button', { hasText: 'Ask' }).isDisabled(), true, '問いが空のうちは押せない')
  await shot('empty')

  // The first round under way: one has answered, one is reading, one is thinking.
  await setup(t, 'opening')
  await wait(400)
  const states = () => pane.locator('.member').evaluateAll((els) => Object.fromEntries(els.map((el) => [el.dataset.member, [...el.classList].filter((c) => ['waiting', 'thinking', 'said', 'failed'].includes(c))[0]])))
  assert.deepEqual(await states(), { cautious: 'thinking', bold: 'said', user: 'thinking' })
  assert.match(await pane.locator('.member[data-member="cautious"] .word').textContent(), /^Reading TeamPane\.vue$/, '形の中はファイル名だけ')
  assert.match(await pane.locator('.card').first().innerText(), /Reading app\/src\/renderer\/src\/components\/TeamPane\.vue/, 'カードには道筋ごと')
  assert.equal(await pane.locator('.member[data-member="bold"] .word').textContent(), 'For')
  assert.match(await pane.locator('.phase').innerText(), /First answers, each alone/)
  assert.equal(await pane.locator('textarea').isDisabled(), true, '進行中は次の問いを出せない')
  assert.equal(await pane.locator('button', { hasText: 'Stop' }).count(), 1)
  // Each shape is its own: a round one drawn with curves, a spiky one with straight lines.
  const shapes = await pane.locator('.member .shape').evaluateAll((els) => els.map((el) => el.getAttribute('d').replace(/[-\d. ]/g, '').replace(/(.)\1+/g, '$1')))
  assert.deepEqual(shapes, ['MCZ', 'MLZ', 'MCZ'])
  // What a shape says stays inside the shape.
  const inside = () => pane.locator('.member').evaluateAll((els) => els.filter((el) => {
    const shape = el.querySelector('.shape').getBoundingClientRect()
    return [...el.querySelectorAll('text')].some((t) => { const r = t.getBoundingClientRect(); return r.width && (r.left < shape.left || r.right > shape.right) })
  }).map((el) => el.dataset.member))
  assert.deepEqual(await inside(), [], '形の中の文字は形からはみ出さない')
  await shot('opening')

  // The whole council.
  await setup(t)
  await wait(500)
  assert.match(await pane.locator('.verdict').textContent(), /In favour, 2 to 0/)
  assert.match(await pane.locator('.phase').innerText(), /^Done/)
  assert.equal(await pane.locator('.arm').count(), 2, '反論は相手へ伸びる腕になる')
  assert.equal(await pane.locator('.member[data-member="cautious"] .changed').count(), 1, '票を変えたことが分かる')
  const card = (name) => pane.locator('.card').filter({ has: page.locator('h3', { hasText: name }) })
  assert.match(await card('Cautious').locator('h3').innerText(), /Against\s*For, if…/, '変える前の票と今の票')
  assert.match(await card('Cautious').innerText(), /If: 区画 6 つ以上のシナリオを足す/)
  assert.match(await card('Cautious').innerText(), /To User's side/)
  assert.match(await card("User's side").locator('h3').innerText(), /Not counted/, '根拠のない票は数えない')
  assert.match(await card("User's side").innerText(), /No evidence/)
  assert.match(await pane.locator('.note').innerText(), /In favour only if\s+Cautious: 区画 6 つ以上/)
  assert.equal(await pane.locator('textarea').isDisabled(), false, '終われば次の問いを出せる')
  assert.deepEqual(await inside(), [])
  // The verdict covers no arm's middle, and the cards take the pane's width.
  const covered = await pane.evaluate((el) => {
    const pill = el.querySelector('.verdict rect').getBoundingClientRect()
    return [...el.querySelectorAll('.arm')].filter((a) => { const p = a.getPointAtLength(a.getTotalLength() / 4), m = a.getScreenCTM(); const x = p.x * m.a + m.e, y = p.y * m.d + m.f; return x > pill.left && x < pill.right && y > pill.top && y < pill.bottom }).length
  })
  assert.equal(covered, 0, '結論が腕の先を隠さない')
  const spread = await pane.evaluate((el) => { const cards = [...el.querySelectorAll('.card')].map((c) => c.getBoundingClientRect()); return (cards.at(-1).right - cards[0].left) / el.clientWidth })
  assert.ok(spread > 0.9, `カードはペインの幅に並ぶ（${spread.toFixed(2)}）`)
  await shot('done')

  // It is kept with the pane: a reopened window shows it again.
  const kept = Object.values((await saved()).panes).find((p) => p.type === 'council').council
  assert.equal(kept.phase, 'done')
  assert.equal(kept.members.length, 3)

  // Asking: Enter sends the question to the bridge; while composing (Japanese input) it does not.
  await pane.locator('textarea').fill('次の問い')
  await pane.locator('textarea').dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
  await wait(150)
  assert.match(await pane.locator('.phase').innerText(), /^Done/, '変換の確定では送らない')
  await pane.locator('textarea').press('Enter')
  await wait(300)
  assert.match(await pane.locator('.question').innerText(), /次の問い/)
  assert.match(await pane.locator('.phase').innerText(), /First answers/)
  await pane.locator('button', { hasText: 'Stop' }).click()
  await wait(200)
  assert.match(await pane.locator('.phase').innerText(), /^Stopped/)
}
