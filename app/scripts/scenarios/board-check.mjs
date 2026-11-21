// Right after an agent draws a whiteboard, the app measures how it shows in the preview (the bridge's whiteboard
// tool asks with a board_check, and tells the agent what boardReport makes of it): cards on cards, text squeezed a
// character or two to a line, content (a table with too many columns) cut off at a card's edge. A board that shows well has nothing found, and a
// page loaded before the drawing is not measured in its place.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const { boardHtml } = await import('../../../bridge/src/board.ts')
const { boardReport } = await import('../../../bridge/src/board-check.ts')

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

const good = {
  title: 'Good',
  cards: [
    { id: 'what', title: 'What it is', html: '<p class="lead">One idea, said plainly.</p><p>Then a short paragraph.</p>' },
    { id: 'how', title: 'How', color: 'purple', html: '<ol class="steps"><li>Open</li><li>Choose</li><li>Confirm</li></ol>' },
    { id: 'table', title: 'Plans', color: 'blue', html: '<table><tr><th>Plan</th><th>承認</th></tr><tr><td>Team</td><td>不要</td></tr></table>' },
  ],
  links: [{ from: 'what', to: 'how', label: 'then' }],
}

// Each card shows one thing badly.
const bad = {
  title: 'Bad',
  cards: [
    {
      id: 'narrow',
      title: 'Too many columns',
      w: 160,
      html: '<table><tr><th>部品</th><th>承認</th><th>状態</th><th>担当</th><th>期限</th><th>備考</th></tr><tr><td>指示</td><td>不要</td><td>済み</td><td>山田</td><td>来週</td><td>なし</td></tr></table>',
    },
    { id: 'wide', title: 'Wide', w: 200, html: '<div style="width:520px;height:20px;background:#ccd"></div>' },
    { id: 'squeeze', title: 'Squeezed', html: '<p>承認の列:</p><div style="width:1.2em">承認待ち</div>' },
    { id: 'p', title: 'Here', x: 0, y: 3000, w: 200, text: 'one' },
    { id: 'q', title: 'Also here', x: 40, y: 3020, w: 200, text: 'two' },
  ],
}

export default async ({ send, main, wait, assert, dir, cwd }) => {
  mkdirSync(join(cwd, 'boards'), { recursive: true })
  let seq = 0
  const check = async (after) => {
    const reqId = `c${++seq}`
    await send({ ev: 'browser', reqId, action: 'board_check', after })
    for (let i = 0; i < 150; i++) {
      const r = await main((_, x) => globalThis.yaguraBrowserReplies.find((y) => y.reqId === x), reqId)
      if (r) return r
      await wait(100)
    }
    throw new Error('no answer to board_check')
  }
  const draw = async (board) => {
    const file = join(cwd, 'boards', `${board.title}.html`)
    const at = Date.now()
    writeFileSync(file, boardHtml(board, `p2/${board.title}`))
    await send({ ev: 'preview', url: file, width: null })
    const r = await check(at)
    assert.ok(r.ok, `測れた: ${r.text}`)
    const png = await main(async ({ webContents }) => (await webContents.getAllWebContents().find((w) => w.getType() === 'webview').capturePage()).toPNG().toString('base64'))
    writeFileSync(join(dir, `${board.title}.png`), Buffer.from(png, 'base64'))
    console.log(`    ${dir}/${board.title}.png`)
    return JSON.parse(r.text)
  }

  const fine = await draw(good)
  assert.equal(fine.measured, true)
  assert.deepEqual({ ...fine, measured: undefined }, { measured: undefined, overlaps: [], covered: [], behind: [], squeezed: [], cut: [] }, 'よく見えるボードには何も出ない')
  assert.match(boardReport(fine), /nothing overlaps/)

  const found = await draw(bad)
  console.log(`    ${JSON.stringify(found)}`)
  assert.deepEqual(found.overlaps, [['p', 'q']], '重ねて置いたカード')
  assert.deepEqual(found.squeezed, [{ card: 'squeeze', text: '承認待ち' }], '1 行に 1 文字ずつの縦書き')
  // A table's short cells stay on one line, so too many columns go past the card rather than down it.
  assert.deepEqual(found.cut, ['narrow', 'wide'], 'カードより広い表と中身')
  const report = boardReport(found)
  console.log(report.split('\n').map((l) => `    ${l}`).join('\n'))
  assert.match(report, /Cards "p" and "q" overlap/)

  // The board shown was loaded before this "drawing": it is not measured in place of the new one.
  const stale = await check(Date.now() + 60_000)
  assert.equal(stale.ok, false)
  assert.match(stale.text, /did not show in the preview in time/)
}
