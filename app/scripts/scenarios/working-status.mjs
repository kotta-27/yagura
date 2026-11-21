// The status line under a working agent: between tools it says what the agent last did, and after 30 seconds
// without a word to the user it says how long it has been quiet. (Waits 30 seconds.)
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ page, send, wait, assert, shot }) => {
  const line = () => page.locator('.working').first().innerText()
  await send({ ev: 'user', text: 'Find why the usage colour looks red', notes: [], reviews: [], images: [] })
  await send({ ev: 'tool_use', toolUseId: 't1', name: 'Bash', input: { command: 'grep -n level usage.ts' }, sub: null, at: Date.now() })
  await wait(300)
  assert.match(await line(), /Running Bash…\s*grep -n level usage\.ts/, 'ツールが動いている間はそのツール')
  // The mark beside it: a 3×3 of cells, each lit in turn by its diagonal (the ripple runs corner to corner).
  const cells = await page.locator('.working .cells i').evaluateAll((els) =>
    els.map((el) => ({ delay: getComputedStyle(el).animationDelay, running: el.getAnimations().some((a) => a.animationName.startsWith('cell') && a.playState === 'running') })),
  )
  assert.equal(cells.length, 9, '印は 3×3 のマス')
  assert.ok(cells.every((c) => c.running), 'どのマスも動いている')
  assert.deepEqual([...new Set(cells.map((c) => c.delay))].length, 5, '対角線ごとに 5 段階ずれて灯る')
  await shot('mark', await page.locator('.working').first().boundingBox())
  await send({ ev: 'tool_result', toolUseId: 't1', text: '75: level', images: [], isError: false, sub: null, at: Date.now() })
  await wait(300)
  // Between tools: what it last did, not "Thinking…" alone.
  assert.match(await line(), /Thinking…\s*after Bash grep -n level usage\.ts/, 'ツールの合間は直前のツール')
  assert.doesNotMatch(await line(), /no message/, 'まだ静かな時間は短い')
  await wait(31_000)
  const quiet = await line()
  assert.match(quiet, /no message for 3\ds/, `30 秒を過ぎると、黙っている時間を出す（${quiet}）`)
  await shot('quiet', await page.locator('.working').first().boundingBox())
  // A word to the user resets it.
  await send({ ev: 'text', text: 'The thresholds are 60 and 85%.', sub: null })
  await send({ ev: 'tool_use', toolUseId: 't2', name: 'Read', input: { file_path: '/w/themes.json' }, sub: null, at: Date.now() })
  await wait(1200)
  assert.doesNotMatch(await line(), /no message/, '文章を書いたら消える')
}
