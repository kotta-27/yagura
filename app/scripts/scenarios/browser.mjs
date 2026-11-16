// An agent's browser tools: reading the preview beside it, clicking, typing, keys, scrolling and
// a screenshot, also at a phone's width. Requests are fed as the bridge would send them, and the
// answers are read where the main process hands them back.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const PAGE = `<!doctype html><meta name=viewport content="width=device-width"><title>Form</title>
<h1>Sign up</h1>
<p id="out">Not yet</p>
<button id="count">Count</button>
<button id="later">Ask</button>
<form id="f">
  <label>Name <input id="name" value="old"></label>
  <select id="plan" aria-label="Plan"><option>Free</option><option value="pro">Pro</option></select>
</form>
<div style="height: 3000px"></div>
<button id="far">Far away</button>
<script>
  let n = 0
  window.typed = []
  window.keyups = 0
  document.getElementById('name').addEventListener('input', (e) => typed.push(e.inputType + ':' + e.target.value))
  document.getElementById('name').addEventListener('keyup', () => keyups++)
  later.onclick = () => { out.textContent = 'Thinking…'; setTimeout(() => (out.textContent = 'Answer ready'), 1500) }
  count.onclick = (e) => (out.textContent = 'Clicked ' + ++n + (e.detail === 1 ? ' (one click)' : ''))
  far.onclick = () => (out.textContent = 'Far clicked')
  f.onsubmit = (e) => { e.preventDefault(); out.textContent = 'Sent ' + document.getElementById('name').value + ' / ' + plan.value }
</script>`

// Routed in the fragment by hand, without any framework.
const SPA = `<!doctype html><title>SPA</title><h1 id="where"></h1>
<script>const show = () => (where.textContent = 'At ' + location.hash.slice(1)); addEventListener('hashchange', show); show()</script>`
const BROKEN = `<!doctype html><title>Broken</title><p>Half drawn</p>
<script>console.warn('Prop "size" is deprecated'); console.error('Failed to load /api/items'); null.boom</script>`

export const files = { 'page.html': PAGE, 'spa.html': SPA, 'broken.html': BROKEN }

export const workspace = (cwd) => {
  const w = ws([{ name: 'demo', tabs: [['agent', 'web'], ['agent']] }], {}, cwd)
  for (const p of Object.values(w.panes)) if (p.type === 'web') p.url = `file://${cwd}/page.html`
  return w
}

export default async ({ ws: w, page, send, main, wait, assert, dir, cwd }) => {
  const [withPreview, alone] = Object.values(w.panes).filter((p) => p.type === 'agent').map((p) => p.id)
  let seq = 0
  const act = async (req, id = withPreview) => {
    const reqId = `t${++seq}`
    await send({ ev: 'browser', id, reqId, ...req })
    for (let i = 0; i < 150; i++) {
      const r = await main((_, x) => globalThis.yaguraBrowserReplies.find((y) => y.reqId === x), reqId)
      if (r) return r
      await wait(100)
    }
    throw new Error(`no answer to ${JSON.stringify(req)}`)
  }
  const refOf = (text, label) => Number(new RegExp(`\\[(\\d+)\\] [^\\n]*"${label}"`).exec(text)?.[1])
  const pageSays = () => main(({ webContents }) => webContents.getAllWebContents().find((x) => x.getType() === 'webview').executeJavaScript('out.textContent'))

  await wait(1500)
  // The user is in the agent's input, as is usual while it works: keys meant for the page must not land there.
  const agentInput = page.locator('textarea').first()
  await agentInput.focus()
  const snap = await act({ action: 'snapshot' })
  assert.ok(snap.ok, snap.text)
  assert.match(snap.text, /Title: Form/)
  assert.match(snap.text, /\[\d+\] button "Count"/)
  assert.match(snap.text, /\[\d+\] textbox "Name" value="old"/)
  assert.match(snap.text, /combobox "Plan" selected="Free"/)
  assert.match(snap.text, /button "Far away" below the view/, '画面外の要素も位置つきで並ぶ')
  assert.match(snap.text, /Not yet/, 'ページの文も読める')
  const hidden = await main(({ webContents }) => webContents.getAllWebContents().find((x) => x.getType() === 'webview').executeJavaScript('typeof window.__yaguraRefs'))
  assert.equal(hidden, 'undefined', '番号の控えはページから見えない')

  // A click by number is a real one; the answer reads the page again.
  const clicked = await act({ action: 'click', ref: refOf(snap.text, 'Count') })
  assert.ok(clicked.ok, clicked.text)
  assert.match(clicked.text, /Clicked 1 \(one click\)/)
  assert.equal(await pageSays(), 'Clicked 1 (one click)')

  // Typing replaces what the field held; a <select> takes the option; Enter submits.
  const typed = await act({ action: 'type', ref: refOf(snap.text, 'Name'), text: 'こんにちは Ann' })
  assert.ok(typed.ok, typed.text)
  assert.match(typed.text, /value="こんにちは Ann"/)
  assert.equal(await agentInput.inputValue(), '', 'エージェントの入力欄には入らない')
  assert.ok(await agentInput.evaluate((el) => el === document.activeElement), 'フォーカスもエージェントの入力欄のまま')
  const inPage = (code) => main(({ webContents }, c) => webContents.getAllWebContents().find((x) => x.getType() === 'webview').executeJavaScript(c), code)
  const events = await inPage('typed')
  assert.equal(events.length, [...'こんにちは Ann'].length, `1 文字ごとに input イベントが出る（${JSON.stringify(events)}）`)
  assert.equal(events[0], 'insertText:こ', '元の値は置き換わる')
  assert.equal(events.at(-1), 'insertText:こんにちは Ann')
  assert.equal(await inPage('keyups'), events.length, 'keyup も 1 文字ごと')
  const chose = await act({ action: 'type', selector: '#plan', text: 'Pro' })
  assert.match(chose.text, /Chose "Pro"/)
  await act({ action: 'type', selector: '#name', text: 'Bo', submit: true })
  assert.equal(await pageSays(), 'Sent Bo / pro')

  // Out of view: scrolled to, then clicked.
  const far = await act({ action: 'click', selector: '#far' })
  assert.ok(far.ok, far.text)
  assert.equal(await pageSays(), 'Far clicked')
  const up = await act({ action: 'scroll', direction: 'up' })
  assert.ok(up.ok, up.text)

  // Something slow: waited for once, not read again and again.
  await act({ action: 'click', selector: '#later' })
  const waited = await act({ action: 'wait', gone: 'Thinking…', timeout: 5 })
  assert.ok(waited.ok, waited.text)
  assert.match(waited.text, /After \d\.\ds: "Thinking…" to go — done/)
  assert.match(waited.text, /Answer ready/)
  const shown = await act({ action: 'wait', text: 'Answer ready', selector: '#later' })
  assert.ok(shown.ok, shown.text)
  const never = await act({ action: 'wait', text: 'Never shown', timeout: 1 })
  assert.ok(!never.ok && /Waited 1s for "Never shown" to show, and it did not happen/.test(never.text), never.text.split('\n')[0])
  assert.match(never.text, /URL: /, '待ちきれなくてもページを返す')
  const nothing = await act({ action: 'wait' })
  assert.ok(!nothing.ok && /Give `text`/.test(nothing.text))

  const key = await act({ action: 'press', key: 'Hyper+x' })
  assert.ok(!key.ok && /Unknown key/.test(key.text), '知らないキーは断る')
  const stale = await act({ action: 'click', ref: 999 })
  assert.ok(!stale.ok && /No element \[999\]/.test(stale.text))
  const bad = await act({ action: 'click', selector: '#nope' })
  assert.ok(!bad.ok && /Nothing on the page matches/.test(bad.text))

  const shot = await act({ action: 'screenshot' })
  assert.ok(shot.ok, shot.text)
  writeFileSync(join(dir, 'screenshot.jpg'), Buffer.from(shot.image.data, 'base64'))
  console.log('    ' + join(dir, 'screenshot.jpg'), shot.text)
  const size = await main(({ nativeImage }, d) => nativeImage.createFromBuffer(Buffer.from(d, 'base64')).getSize(), shot.image.data)
  assert.ok(size.width > 100 && size.width <= 1280, `幅を抑えた画像（${size.width}×${size.height}）`)

  // At a phone's width (drawn shrunk to fit the pane), a click still lands on its element.
  await send({ ev: 'preview', id: withPreview, url: `file://${cwd}/page.html`, width: 390 })
  await wait(1500)
  const phone = await act({ action: 'snapshot' })
  assert.match(phone.text, /Viewport: 390×/, phone.text.split('\n').slice(0, 3).join(' | '))
  await act({ action: 'click', ref: refOf(phone.text, 'Count') })
  assert.equal(await pageSays(), 'Clicked 1 (one click)')
  const phoneShot = await act({ action: 'screenshot' })
  writeFileSync(join(dir, 'screenshot-phone.jpg'), Buffer.from(phoneShot.image.data, 'base64'))
  console.log('    ' + join(dir, 'screenshot-phone.jpg'), phoneShot.text)

  assert.equal(await agentInput.inputValue(), '', '最後までエージェントの入力欄には何も入らない')
  assert.ok(await agentInput.evaluate((el) => el === document.activeElement), '最後までフォーカスはエージェントの入力欄')

  // Pages one after another: route paths go after #/ on a page routed in the fragment; what each logs is reported.
  await send({ ev: 'preview', id: withPreview, url: `file://${cwd}/spa.html#/home`, width: 0 })
  await wait(800)
  const toured = await act({ action: 'visit', pages: ['/about', '/contact', `file://${cwd}/broken.html`] })
  writeFileSync(join(dir, 'visit.txt'), toured.text)
  /** What the visit says about its nth page. */
  const visited = (n) => toured.text.split(/^## /m)[n] ?? ''
  assert.ok(toured.ok, toured.text)
  assert.match(toured.text, /^Visited 3 pages; 1 with errors\./)
  assert.match(visited(1), /^1\. \/about\nURL: file:\/\/.*spa\.html#\/about \(reached by URL worked out from the page shown/)
  assert.match(visited(1), /Text: At \/about/)
  assert.match(visited(2), /Console: no errors or warnings\nText: At \/contact/)
  assert.match(visited(3), /Console \(3\):\n  warning: Prop "size" is deprecated[^\n]*\n  error: Failed to load \/api\/items[^\n]*\n  error: Uncaught TypeError/)
  assert.equal(toured.parts.filter((p) => p.image).length, 3, '1 ページに 1 枚')
  const bare = await act({ action: 'visit', pages: ['/x'], screenshots: false })
  assert.equal(bare.parts.filter((p) => p.image).length, 0, '画像なしも選べる')

  // An agent with no preview in its tab is told so.
  const none = await act({ action: 'snapshot' }, alone)
  assert.ok(!none.ok && /No preview is open/.test(none.text))
}
