// The browser tools on the Vue app in /playground, as an agent would use them: a chat box that
// sends on Enter and streams its answer, a password rule checked on keyup, a menu that opens on
// pointerdown, pages reached through router links. All the while the user's cursor stays in the
// agent's input, untouched. Needs `npm install` in /playground once.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { workspace as ws } from '../check.mjs'

const PLAYGROUND = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'playground')
/** Not the port `npm run dev` uses, so a server left running there is no obstacle. */
const PORT = 5391
const URL = `http://localhost:${PORT}/`

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web'], ['agent']] }], {}, cwd)

export default async ({ ws: w, page, send, main, wait, assert, dir, menu }) => {
  const vite = join(PLAYGROUND, 'node_modules', '.bin', 'vite')
  assert.ok(existsSync(vite), 'playground の依存が入っている（cd playground && npm install）')
  const server = spawn(vite, ['--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' })
  try {
    for (let i = 0; i < 50 && !(await fetch(URL).then((r) => r.ok).catch(() => false)); i++) await wait(200)
    await run({ w, page, send, main, wait, assert, dir, menu })
  } finally {
    server.kill()
  }
}

async function run({ w, page, send, main, wait, assert, dir, menu }) {
  const [agent, other] = Object.values(w.panes).filter((p) => p.type === 'agent').map((p) => p.id)
  let seq = 0
  const act = async (req, id = agent) => {
    const reqId = `t${++seq}`
    await send({ ev: 'browser', id, reqId, ...req })
    for (let i = 0; i < 300; i++) {
      const r = await main((_, x) => globalThis.yaguraBrowserReplies.find((y) => y.reqId === x), reqId)
      if (r) return r
      await wait(100)
    }
    throw new Error(`no answer to ${JSON.stringify(req)}`)
  }
  /** The number of the element with this role whose name starts with the label. */
  const ref = (text, role, label) => {
    const n = Number(new RegExp(`\\[(\\d+)\\] ${role} "${label}`).exec(text)?.[1])
    assert.ok(n, `${role} "${label}" が一覧にある`)
    return n
  }
  const status = (text) => /Status: (.*)/.exec(text)?.[1]

  const input = page.locator('textarea').first()
  await input.focus()
  await input.fill('（ユーザーが書きかけの文）')

  // Shown as the agent's preview tool would, and read straight away: the read waits for the page.
  await send({ ev: 'preview', id: agent, url: URL })
  let s = await act({ action: 'wait', text: 'Status: Ready' })
  assert.ok(s.ok, s.text)

  // Ask: typed text reaches the component's state (Send comes alive), Enter sends,
  // and the streamed answer is waited for once.
  assert.match(s.text, /button "Send" disabled/)
  s = await act({ action: 'type', ref: ref(s.text, 'textbox', 'Ask a question'), text: '会議室の予約方法は？' })
  assert.ok(s.ok, s.text)
  assert.match(s.text, /button "Send"(?! disabled)/, '入力で送信ボタンが押せるようになる')
  s = await act({ action: 'press', key: 'Enter' })
  assert.equal(status(s.text), 'Asked: 会議室の予約方法は？', 'Enter で送られる')
  s = await act({ action: 'wait', text: 'Answered', timeout: 15 })
  assert.ok(s.ok, s.text)
  assert.match(s.text, /You asked "会議室の予約方法は？"\. Here is an answer .* as a streamed reply would\./)
  s = await act({ action: 'type', selector: '#question', text: 'line one' })
  s = await act({ action: 'press', key: 'Shift+Enter' })
  assert.equal(status(s.text), 'Answered', 'Shift+Enter では送らない')

  // Sign in, through the router link: the button only comes alive through keyup.
  s = await act({ action: 'click', ref: ref(s.text, 'link', 'Sign in') })
  assert.match(s.text, /URL: .*#\/sign-in/)
  s = await act({ action: 'type', ref: ref(s.text, 'textbox', 'Email'), text: 'ann@example.com' })
  s = await act({ action: 'type', ref: ref(s.text, 'textbox', 'Password'), text: 'secret12' })
  assert.match(s.text, /button "Sign in"(?! disabled)/, 'keyup でボタンが押せるようになる')
  assert.match(s.text, /textbox "Password" password, value="•••"/, 'パスワードは伏せる')
  s = await act({ action: 'click', ref: ref(s.text, 'checkbox', 'Remember me') })
  assert.match(s.text, /checkbox "Remember me" checked/)
  s = await act({ action: 'click', ref: ref(s.text, 'button', 'Sign in') })
  assert.equal(status(s.text), 'Welcome, ann@example.com (remembered)')

  // List: the menu opens on pointerdown; a choice reorders the list.
  s = await act({ action: 'click', ref: ref(s.text, 'link', 'List') })
  s = await act({ action: 'click', ref: ref(s.text, 'button', 'Sort by') })
  assert.match(s.text, /button "Sort by" expanded=true/, 'pointerdown で開く')
  s = await act({ action: 'click', ref: ref(s.text, 'menuitem', 'Most viewed') })
  assert.equal(status(s.text), 'Sorted by Most viewed')
  assert.match(s.text, /Expense claims[^]*Booking a meeting room[^]*Ordering supplies/, '閲覧数の順に並ぶ')

  // Recording how things move: the menu animating in, then appearing at once with its animation off.
  const recorded = {}
  const record = async (name, selector, doIt, stop = {}) => {
    const started = await act({ action: 'record', selector })
    assert.ok(started.ok, started.text)
    await doIt()
    const r = await act({ action: 'record_stop', ...stop })
    assert.ok(r.ok, r.text)
    recorded[name] = r
    writeFileSync(join(dir, `record-${name}.txt`), r.text)
    r.parts.filter((p) => p.image).forEach((p, i) => writeFileSync(join(dir, `record-${name}-${i + 1}.jpg`), Buffer.from(p.image.data, 'base64')))
    return r.text
  }
  let rep = await record('menu', 'ul[role=menu]', () => act({ action: 'click', selector: '#menu-button' }))
  assert.match(rep, /Watched element: ANIMATED — changed over \d+ frames in a row, [\d.]+s–[\d.]+s: appeared, then .*opacity 0\.\d+ → 1\.00.*transform matrix/, rep)
  assert.match(rep, /transition (opacity|transform) on ul/, 'Vue の Transition が動いたと分かる')
  assert.match(rep, /Frames: smooth/, rep)
  await act({ action: 'click', selector: '#menu-button' })
  await act({ action: 'click', selector: '#animate' })
  await wait(400)
  rep = await record('menu-plain', 'ul[role=menu]', () => act({ action: 'click', selector: '#menu-button' }))
  assert.match(rep, /Watched element: JUMPED — changed at once \(no in-between frames\)\n  [\d.]+s: appeared/, rep)
  assert.match(rep, /Animations: no CSS animation/)
  await act({ action: 'click', selector: '#menu-button' })

  // A streamed answer: even, then with a stall and a moment of heavy work.
  await act({ action: 'click', ref: ref((await act({ action: 'snapshot' })).text, 'link', 'Ask') })
  rep = await record('stream', '#answer', () => act({ action: 'type', selector: '#question', text: 'Smooth?', submit: true }), { text: 'Answered', timeout: 15 })
  assert.match(rep, /Text: \d+ updates/, rep)
  assert.doesNotMatch(rep, /Stalls \(500ms or more\): [^\n]*before (?!0\.\d+s)/, '流れ始めてからは停滞がない（最初の Thinking… の間は除く）')
  assert.match(rep, /Watched element: JUMPED/, '行が増えて高さが変わるのはアニメーションではない')
  assert.match(rep, /Frames: smooth/, rep)
  await act({ action: 'click', selector: '#uneven' })
  rep = await record('stream-uneven', '#answer', () => act({ action: 'type', selector: '#question', text: 'Uneven?', submit: true }), { text: 'Answered', timeout: 15 })
  assert.match(rep, /Stalls \(500ms or more\): .*1\.1\ds before/, rep)
  assert.match(rep, /Frames: NOT SMOOTH — \d+ hitch/, '重い処理でフレームが止まったと分かる')
  assert.match(rep, /Long tasks: [1-9]/, rep)
  assert.ok(recorded['stream-uneven'].parts.filter((p) => p.image).length >= 2, '連続写真が付く')

  // The recording can be watched back: a player next to its pictures, opened in the preview.
  const player = /Player: (\S+player\.html) \((\d+) pictures/.exec(rep)
  assert.ok(player, '再生用のファイルの場所が書かれる')
  assert.ok(existsSync(player[1]))
  const pictures = readdirSync(join(dirname(player[1]), 'frames')).length
  assert.equal(pictures, Number(player[2]), '絵はすべて保存される')
  assert.ok(pictures >= 20, `間引かずに残る（${pictures} 枚）`)
  await send({ ev: 'preview', id: agent, url: player[1] })
  let p = await act({ action: 'wait', text: 'Report' })
  assert.match(p.text, /Title: Recording — Playground/)
  assert.match(p.text, /button "[\d.]+s No new text for 1\.1\ds"/, '停滞の目印がある')
  assert.match(p.text, /button "[\d.]+s Frame held 2\d\dms"/, 'カクつきの目印がある')
  assert.match(p.text, /button "[\d.]+s Long task 250ms"/)
  p = await act({ action: 'click', selector: '#marks button:nth-of-type(1)' })
  const stallMark = /\[(\d+)\] button "([\d.]+)s–[\d.]+s No new text for 1\.1/.exec(p.text)
  assert.ok(stallMark, p.text)
  p = await act({ action: 'click', ref: Number(stallMark[1]) })
  const at = Number(/([\d.]+)s \/ [\d.]+s/.exec(p.text)?.[1])
  assert.ok(Math.abs(at - (Number(stallMark[2]) - 0.15)) < 0.02, `目印を押すとその少し前へ飛ぶ（${at}s）`)
  writeFileSync(join(dir, 'player.jpg'), Buffer.from((await act({ action: 'screenshot' })).image.data, 'base64'))
  await act({ action: 'scroll', selector: '#seek' })
  writeFileSync(join(dir, 'player-top.jpg'), Buffer.from((await act({ action: 'screenshot' })).image.data, 'base64'))
  p = await act({ action: 'click', selector: '#play' })
  await wait(600)
  p = await act({ action: 'snapshot' })
  assert.ok(Number(/([\d.]+)s \/ [\d.]+s/.exec(p.text)?.[1]) > at + 0.3, '再生すると進む')
  await send({ ev: 'preview', id: agent, url: URL })
  await act({ action: 'wait', text: 'Status:' })

  // The pane changing size while recording (the sidebar folded): said so, not taken for the app moving.
  rep = await record('resize', '#answer', async () => {
    await menu('sidebar')
    await wait(600)
  })
  assert.match(rep, /Viewport: resized \d+×\d+ → \d+×\d+/, rep)
  await menu('sidebar')
  await wait(400)

  // The pages vue-component-graph's impact lists, passed as they are: the app's router finds them.
  const toured = await act({ action: 'visit', pages: ['/', '/sign-in', '/list', '/no-such-page'] })
  writeFileSync(join(dir, 'visit.txt'), toured.text)
  /** What the visit says about its nth page. */
  const visited = (n) => toured.text.split(/^## /m)[n] ?? ''
  assert.ok(toured.ok, toured.text)
  assert.match(visited(2), /^2\. \/sign-in\nURL: http:\/\/localhost:\d+\/#\/sign-in \(reached by Vue Router/, 'hash 方式を自分で解決する')
  assert.match(visited(3), /Text: Playground Ask Sign in List Status: .*Sort by Count/)
  assert.match(visited(4), /No route matches this path/, '存在しないルートは知らせる')
  assert.equal(toured.parts.filter((p) => p.image).length, 4)
  assert.match(toured.text, /^Visited 4 pages; 1 with errors\./, '問題があったのは存在しないルートだけ')
  for (const n of [1, 2, 3]) assert.match(visited(n), /Console: no errors or warnings/, `${n} ページ目にエラーはない`)

  assert.equal(await input.inputValue(), '（ユーザーが書きかけの文）', 'ユーザーの書きかけには何も足されない')
  assert.ok(await input.evaluate((el) => el === document.activeElement), 'フォーカスはユーザーの入力欄のまま')
  // The window as it really looks (Playwright's own screenshot misplaces the page inside a webview).
  const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
  writeFileSync(join(dir, 'after.png'), Buffer.from(png, 'base64'))
  toured.parts.filter((p) => p.image).forEach((p, i) => writeFileSync(join(dir, `visit-${i + 1}.jpg`), Buffer.from(p.image.data, 'base64')))
  console.log('    ' + toured.text.split('\n')[0])
  console.log('    ' + join(dir, 'after.png'))

  // A tab with no preview yet: the agent opens one and reads it at once.
  await send({ ev: 'preview', id: other, url: URL })
  const fresh = await act({ action: 'snapshot' }, other)
  assert.ok(fresh.ok, fresh.text)
  assert.match(fresh.text, /Title: Playground/)
}
