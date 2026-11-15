// With a real agent (Claude is called: it uses the usage limits), how the sidebar names the
// work: the request at once, then the summary, then the name from the agent's first reply.
// Run it by name: npm run check -- live-summary
import { workspace as ws } from '../check.mjs'

export const live = true
export const workspace = (cwd) => ws([{ name: 'live', tabs: [['agent']] }], {}, cwd)
export const config = { agent: { kind: 'agent', model: 'claude-haiku-5-5', mode: 'acceptEdits' } }
export const files = {
  'notes/a.txt': 'apple\nbanana\ncherry\n',
  'notes/b.txt': 'one\ntwo\nthree\nfour\nfive\n',
}

export default async ({ page, assert, shot, wait }) => {
  const row = page.locator('nav .space .sub.task').first()
  // The row goes once the agent is done: do not wait out the default timeout for it.
  const title = () => row.locator('.what').innerText({ timeout: 200 }).catch(() => '')
  const doing = () => row.locator('.doing').innerText({ timeout: 200 }).catch(() => '')
  const done = () => page.locator('.done').count()
  const input = page.locator('.composer textarea')

  /** Sends a request and writes down every name the row takes until the agent is done. */
  async function ask(text, label) {
    const before = await done()
    const t0 = Date.now()
    await input.fill(text)
    await input.press('Enter')
    const seen = []
    let last = ''
    while (Date.now() - t0 < 120000) {
      const now = await title()
      const step = await doing()
      if (now && now !== last) {
        seen.push({ at: ((Date.now() - t0) / 1000).toFixed(1) + 's', title: now, doing: step })
        last = now
      }
      // Nobody answers a permission request here: the name is all this waits for.
      if ((await done()) > before || step.startsWith('Needs approval')) break
      await wait(100)
    }
    await wait(5000) // a name made from the reply can come after the turn ends
    const end = await title()
    if (end !== last) seen.push({ at: ((Date.now() - t0) / 1000).toFixed(1) + 's', title: end, doing: '(終了後)' })
    console.log(`  ── ${label}: 「${text}」`)
    for (const s of seen) console.log(`     ${s.at.padStart(6)}  ${s.title}   — ${s.doing}`)
    return seen
  }

  const first = await ask('notes フォルダの各ファイルの行数を数えて、表にして教えて', '1 回目')
  assert.ok(first.length, '行が出た')
  assert.match(first[0].title, /notes フォルダ/, '送った直後は依頼文')
  assert.ok(parseFloat(first[0].at) < 1, '1 秒以内に出る')
  await shot('first')

  // The agent shows its rows only while at work or unseen; the pane is in view, so "done" rows vanish.
  const second = await ask('それと同じことを、各ファイルの文字数でもやって', '2 回目')
  assert.ok(second.length, '2 回目も行が出た')
  assert.match(second[0].title, /それと同じこと/, '送った直後は新しい依頼文（前の名前ではない）')
  assert.ok(parseFloat(second[0].at) < 1)
  await shot('second')
}
