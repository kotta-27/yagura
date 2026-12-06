// Screenshots of the app for the landing page (site/shots/). The conversation is made up;
// nothing is sent to Claude. Run by name: npm run check -- site-shots
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const manual = true
// The site is a night sky in blue-black: the app's Slate theme sits in it best.
export const config = { theme: 'slate' }


const OUT = new URL('../../../site/shots/', import.meta.url).pathname

// The storefront is served on localhost:4173 while the pictures are taken, so the address bar reads like a dev server.
// If something else already listens there, the run stops rather than photograph someone else's page.
let server = null
let serverError = null
const PORT = 4173

export const workspace = (cwd) => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(readFileSync(join(cwd, 'storefront', 'index.html')))
  })
  server.on('error', (e) => (serverError = e))
  server.listen(PORT)
  // A run that fails before the end must not be kept alive by it.
  server.unref()
  const w = ws(
    [
      { name: 'yagura', branch: 'main', tabs: [['agent', 'diff'], ['agent']], tabNames: ['native select'] },
      { name: 'storefront', branch: 'yagura/checkout', tabs: [['agent', 'web']] },
      { name: 'api', branch: 'main', tabs: [['agent']] },
    ],
    {},
    cwd,
  )
  for (const p of Object.values(w.panes)) {
    if (p.type === 'diff') Object.assign(p, { scope: 'agent', split: true, comments: [] })
    if (p.type === 'web') Object.assign(p, { url: `http://localhost:${PORT}/`, viewport: { width: 390, height: 844, mobile: true } })
  }
  return w
}

const OLD_CSS = `/* drop-downs */
select.field {
  appearance: none;
  background: var(--ink) url(chevron.svg) no-repeat right 9px center;
  color: var(--text);
}
`
const NEW_CSS = `/* drop-downs: the native <select>, styled */
select.field,
select.field::picker(select) {
  appearance: base-select;
}
select.field {
  display: flex;
  align-items: center;
  color: var(--text);
}
select.field::picker(select) {
  padding: 4px;
  border: 1px solid var(--line-strong);
  background: var(--raised);
}
select.field option::checkmark {
  color: var(--accent);
}
`
const STORE = `<!doctype html><meta name=viewport content="width=device-width">
<style>
*{box-sizing:border-box;margin:0}body{font:15px/1.5 -apple-system,system-ui,sans-serif;background:#f6f1ea;color:#2a211b}
header{display:flex;justify-content:space-between;align-items:center;padding:18px 20px}b.logo{font:800 20px Georgia,serif;letter-spacing:-.02em}
nav span{display:inline-block;width:22px;height:2px;background:#2a211b;box-shadow:0 6px #2a211b,0 -6px #2a211b}
.hero{margin:6px 16px;border-radius:18px;padding:30px 22px 26px;background:linear-gradient(160deg,#c8633b,#8f2f1f);color:#fff7ef}
.hero small{letter-spacing:.14em;text-transform:uppercase;font-size:11px;opacity:.8}.hero h1{font:700 34px/1.05 Georgia,serif;margin:10px 0 12px}
.hero p{opacity:.9}.btn{display:inline-block;margin-top:18px;padding:12px 18px;border-radius:999px;background:#fff7ef;color:#8f2f1f;font-weight:700}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:18px 16px}.card{background:#fff;border-radius:14px;padding:14px}
.card i{display:block;height:84px;border-radius:10px;margin-bottom:10px;background:linear-gradient(135deg,#e9d7c3,#d4b08c)}.card:nth-child(2) i{background:linear-gradient(135deg,#cfd8c4,#93a77f)}
.card:nth-child(3) i{background:linear-gradient(135deg,#e4c6c0,#b9776b)}.card:nth-child(4) i{background:linear-gradient(135deg,#d6d1e6,#8f86b5)}
.card b{display:block}.card em{font-style:normal;color:#8a6f5c;font-size:13px}
.bar{position:fixed;left:16px;right:16px;bottom:16px;padding:14px 18px;border-radius:14px;background:#2a211b;color:#fff7ef;display:flex;justify-content:space-between;font-weight:600}
</style>
<header><b class=logo>Ember &amp; Oak</b><nav><span></span></nav></header>
<section class=hero><small>Single-origin, every month</small><h1>Coffee that finds you.</h1><p>Roasted on Monday, at your door by Thursday. Skip or cancel any time.</p><span class=btn>Start a subscription</span></section>
<div class=grid><div class=card><i></i><b>Huila, Colombia</b><em>Panela, orange</em></div><div class=card><i></i><b>Sidama, Ethiopia</b><em>Jasmine, peach</em></div>
<div class=card><i></i><b>Cerrado, Brazil</b><em>Cocoa, hazelnut</em></div><div class=card><i></i><b>Kayanza, Burundi</b><em>Plum, black tea</em></div></div>
<div class=bar><span>2 bags · every 2 weeks</span><span>$28 →</span></div>`

export const files = {
  'src/style.css': NEW_CSS,
  'storefront/index.html': STORE,
}

export default async ({ page, send, wait, main, cwd, dir, menu }) => {
  await wait(200)
  if (serverError || !server?.listening) throw new Error(`localhost:${PORT} is taken: ${serverError?.message ?? 'not listening'}`)
  mkdirSync(OUT, { recursive: true })
  /** The window's own pixels (or a part, in CSS px), saved for the site. */
  const grab = async (name, rect) => {
    const png = await main(async ({ BrowserWindow }, r) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(r ?? undefined)).toPNG().toString('base64'), rect ?? null)
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(png, 'base64'))
    console.log('    site/shots/' + name + '.png')
  }
  /** The staging leftovers (the seeded request and the "previous conversation" mark) out of the picture. */
  const tidy = () =>
    page.evaluate((dir) => {
      for (const el of document.querySelectorAll('.notice')) if (/Previous conversation/.test(el.textContent)) el.remove()
      for (const el of document.querySelectorAll('.user')) if (/シナリオの会話/.test(el.textContent)) el.remove()
      document.querySelector('.toast')?.remove()
      // The instance's scratch folder reads as a project folder.
      const home = (t) => t.split(dir).join('~/work/yagura')
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue.includes(dir)) n.nodeValue = home(n.nodeValue)
      for (const input of document.querySelectorAll('input')) if (input.value.includes(dir)) input.value = input.value.replace('file://' + dir + '/storefront/index.html', 'localhost:5173').split(dir).join('~/work/yagura')
    }, cwd)
  const now = Date.now()
  const ev = (id, e) => send({ id, ...e })
  const use = (id, toolUseId, name, input, sub = null, ago = 0) => ev(id, { ev: 'tool_use', toolUseId, name, input, sub, at: now - ago * 1000 })
  const res = (id, toolUseId, text, sub = null, ago = 0, isError = false) => ev(id, { ev: 'tool_result', toolUseId, text, images: [], isError, sub, at: now - ago * 1000 })
  const P = (f) => `${cwd}/${f}`

  // ── yagura / native select (p2 agent, p3 changes) ──
  await ev('p2', { ev: 'user', text: 'Replace the custom drop-down in Settings with a native <select>', notes: [], reviews: [], images: [] })
  await ev('p2', { ev: 'summary', text: 'Native select picker', turn: 2 })
  await ev('p2', { ev: 'text', text: 'Chromium 156 supports `appearance: base-select`, so the native element can look exactly like ours — and keep the keyboard and screen-reader behaviour for free. Reading the current component first.', sub: null })
  await use('p2', 'r1', 'Read', { file_path: P('src/components/Select.vue') }, null, 120)
  await res('p2', 'r1', 'a\n'.repeat(266))
  await use('p2', 'r2', 'Read', { file_path: P('src/components/Overlays.vue') }, null, 118)
  await res('p2', 'r2', 'a\n'.repeat(469))
  await use('p2', 'g1', 'Grep', { pattern: '<Select', path: P('src') }, null, 116)
  await res('p2', 'g1', 'src/components/Overlays.vue')
  await use('p2', 'b1', 'Bash', { command: 'npx electron-vite build' }, null, 110)
  await res('p2', 'b1', '✓ built in 312ms')
  // The app reads only copies kept in its own baselines folder.
  const before = join(dir, 'state', 'baselines', 'shots', 'style.css')
  mkdirSync(join(dir, 'state', 'baselines', 'shots'), { recursive: true })
  writeFileSync(before, OLD_CSS)
  await ev('p2', { ev: 'baseline', path: P('src/style.css'), snapshot: before })
  await use('p2', 'e1', 'Edit', { file_path: P('src/style.css'), old_string: OLD_CSS, new_string: NEW_CSS }, null, 90)
  await res('p2', 'e1', 'ok')
  await ev('p2', { ev: 'tool_use', toolUseId: 'td', name: 'TodoWrite', sub: null, at: now - 80000, input: { todos: [
    { content: 'Style the native select', activeForm: 'Styling the native select', status: 'completed' },
    { content: 'Move the dialogs to <dialog>', activeForm: 'Moving the dialogs to <dialog>', status: 'in_progress' },
    { content: 'Update the check scenarios', activeForm: 'Updating the check scenarios', status: 'pending' },
  ] } })
  await res('p2', 'td', 'ok')
  await ev('p2', { ev: 'text', text: 'Styled. Now checking where the old component is still used, and planning the dialog move.', sub: null })
  await use('p2', 'A', 'Agent', { subagent_type: 'Explore', description: 'Find every use of the old Select', prompt: 'List every place that imports Select.vue.' }, null, 31)
  await use('p2', 'B', 'Agent', { subagent_type: 'Plan', description: 'Plan the move to <dialog>', prompt: 'Plan it.' }, null, 61)
  await ev('p2', { ev: 'task', taskId: 'ta', toolUseId: 'A', background: false })
  await ev('p2', { ev: 'task', taskId: 'tb', toolUseId: 'B', background: false })
  await use('p2', 'a1', 'Grep', { pattern: 'Select.vue', path: P('src') }, 'A', 25)
  await res('p2', 'a1', 'x', 'A', 24)
  await use('p2', 'a2', 'Read', { file_path: P('src/components/Overlays.vue') }, 'A', 8)
  await ev('p2', { ev: 'task_progress', taskId: 'ta', toolUseId: 'A', tokens: 18800, tools: 4, ms: 31000, last: 'Read' })
  await ev('p2', { ev: 'task_done', taskId: 'tb', toolUseId: 'B', status: 'completed', summary: '## Move to <dialog>\n\n1. Render one `<dialog>` and open it with `showModal()`\n2. `closedby="any"` for Esc and clicks outside', tokens: 31200, tools: 9, ms: 61000, at: now - 3000 })
  await res('p2', 'B', 'done', null, 3)
  await use('p2', 'b2', 'Bash', { command: 'npm run check -- settings' }, null, 2)
  await ev('p2', { ev: 'permission', reqId: 'q1', tool: 'Bash', input: { command: 'npm run check -- settings' }, reason: null, toolUseId: 'b2', fromSub: false })

  // ── yagura / tab 2 (p5) — waiting on nothing, done unseen
  await ev('p5', { ev: 'user', text: 'Write the README in English', notes: [], reviews: [], images: [] })
  await ev('p5', { ev: 'summary', text: 'README in English', turn: 2 })
  await ev('p5', { ev: 'result', ok: true, cost: 0, turns: 4, durationMs: 41000 })

  // ── storefront (p8 agent, p9 web)
  await ev('p8', { ev: 'user', text: 'The checkout bar covers the last row of products on phones — fix it', notes: [], reviews: [], images: [] })
  await ev('p8', { ev: 'summary', text: 'Checkout bar overlap on phones', turn: 2 })
  await ev('p8', { ev: 'text', text: 'Reproduced at 390px: the fixed bar sits on top of the grid. I’ll pad the page by the bar’s height and check it in the preview.', sub: null })
  await use('p8', 's1', 'Read', { file_path: P('storefront/index.html') }, null, 50)
  await res('p8', 's1', 'x\n'.repeat(40))
  await use('p8', 's2', 'mcp__yagura__preview', { url: P('storefront/index.html'), width: 390 }, null, 40)
  await res('p8', 's2', 'Shown in the web pane at 390px wide')
  await use('p8', 's3', 'Grep', { pattern: 'position: ?fixed', path: P('storefront') }, null, 35)
  await res('p8', 's3', 'index.html')
  await use('p8', 's4', 'Edit', { file_path: P('storefront/index.html'), old_string: '.grid{display:grid', new_string: '.grid{padding-bottom:84px;display:grid' }, null, 20)

  // ── api (p11) — at work
  await ev('p12', { ev: 'user', text: 'Rate-limit the /search endpoint per API key', notes: [], reviews: [], images: [] })
  await ev('p12', { ev: 'summary', text: 'Per-key rate limit on /search', turn: 2 })
  await use('p12', 'k1', 'Bash', { command: 'go test ./internal/ratelimit/...' }, null, 12)

  // Usage last, again after the instance's own figures come in.
  const usage = () =>
    send({ ev: 'usage', items: [
      { label: 'Current session', pct: 46, resets: (() => { const d = new Date(Date.now() + 187 * 60000); return `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()} at ${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}${d.getHours() < 12 ? 'am' : 'pm'} (Asia/Tokyo)` })() },
      { label: 'Current week (all models)', pct: 21, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' },
      { label: 'Current week (Fable)', pct: 31, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' },
    ] })
  for (let i = 0; i < 4; i++) {
    await usage()
    await wait(700)
  }
  // The changes pane reads the agent's edits when asked again.
  await page.locator('.slot:visible button[title*="Refresh"]').first().click().catch(() => {})
  // The pointer off the button, so its tooltip is not in the picture.
  await page.mouse.move(120, 400)
  await wait(1500)
  await tidy()
  await wait(300)

  // 1. the whole window
  await grab('hero')
  // 2. the sidebar
  await grab('sidebar', { x: 0, y: 0, width: 236, height: 940 })
  // 3. the agent pane with a subagent opened
  await page.locator('.scroll').first().getByText('Plan the move to <dialog>', { exact: true }).click()
  await wait(300)
  await page.evaluate(() => document.querySelectorAll('.scroll')[0]?.scrollTo(0, 99999))
  const pane = await page.locator('.slot').first().boundingBox()
  await grab('agent', { x: Math.round(pane.x), y: Math.round(pane.y), width: Math.round(pane.width), height: Math.round(pane.height) })

  // 4. the storefront space: agent and a phone-width preview
  await page.locator('nav .space', { has: page.locator('.name', { hasText: /^storefront$/ }) }).locator('.pick').click()
  await wait(2500)
  await tidy()
  await grab('preview')

  // 5. part of the page dragged over, then handed to the agent: the last row of cards and the bar on top of it
  // Recorded as it goes, for the site's moving picture (shots/point.gif): frames of the window right of the
  // sidebar, ten a second, with a pointer drawn in (a capture of the page has none).
  const frames = join(dir, 'frames')
  rmSync(frames, { recursive: true, force: true })
  mkdirSync(frames)
  let shot = 0
  const SIDE = 236
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const frame = async (hold = 1) => {
    await tidy()
    const png = await main(async ({ BrowserWindow }, r) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(r)).toPNG().toString('base64'), { x: SIDE, y: 0, width: size.width - SIDE, height: size.height })
    for (let i = 0; i < hold; i++) writeFileSync(join(frames, `f${String(shot++).padStart(3, '0')}.png`), Buffer.from(png, 'base64'))
  }
  await page.evaluate(() => {
    const c = document.createElement('div')
    c.id = 'drawn-pointer'
    c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:22px;height:22px;filter:drop-shadow(0 1px 2px #000a)'
    c.innerHTML = '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2l14 8.2-6.3 1.3 3.9 6.6-2.5 1.4-3.8-6.6L4 17.2z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/></svg>'
    document.body.append(c)
  })
  const pointer = (on) => page.evaluate((on) => (document.getElementById('drawn-pointer').style.display = on ? '' : 'none'), on)
  let at = [SIDE + 300, 420]
  /** The pointer, real and drawn, to a place in a few eased steps: a frame at each. */
  const glide = async (x, y, steps = 6) => {
    const [x0, y0] = at
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const e = t * t * (3 - 2 * t)
      at = [x0 + (x - x0) * e, y0 + (y - y0) * e]
      await page.mouse.move(at[0], at[1])
      await page.evaluate(([px, py]) => (document.getElementById('drawn-pointer').style.translate = `${px - 3}px ${py - 2}px`), at)
      await wait(40)
      await frame()
    }
  }
  await glide(at[0], at[1], 1)
  await frame(5)
  const button = await page.locator('.slot:visible button', { hasText: /Select area/ }).boundingBox()
  await glide(button.x + button.width / 2, button.y + button.height / 2, 7)
  await frame(2)
  await page.mouse.down()
  await page.mouse.up()
  await wait(300)
  await frame(3)
  const layer = await page.locator('.slot:visible .pick').boundingBox()
  const k = layer.width / 390
  await glide(layer.x + 8 * k, layer.y + 545 * k, 7)
  await frame(2)
  await page.mouse.down()
  await glide(layer.x + 382 * k, layer.y + 838 * k, 13)
  await wait(250)
  await frame(5)
  await pointer(false)
  await tidy()
  await grab('pick')
  await pointer(true)
  await page.mouse.up()
  // The picture is cut out and lands in the agent's input.
  for (let i = 0; i < 10; i++) {
    await wait(140)
    await frame()
  }
  const line = 'The bar still covers the last row here — pad the grid by its height'
  const input = page.locator('.slot:visible textarea').first()
  const field = await input.boundingBox()
  await glide(field.x + 150, field.y + field.height / 2, 6)
  for (let n = 4; n < line.length + 4; n += 4) {
    await input.fill(line.slice(0, n))
    await frame()
  }
  await wait(300)
  await frame(22)
  await pointer(false)
  await tidy()
  await grab('picked')
  await page.evaluate(() => document.getElementById('drawn-pointer').remove())
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '10', '-i', join(frames, 'f%03d.png'), '-vf', 'scale=1120:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle', '-loop', '0', join(OUT, 'point.gif')])
    console.log(`    site/shots/point.gif (${shot} frames)`)
  } catch (e) {
    console.log(`    point.gif not made (ffmpeg: ${e.message.split('\n')[0]}); the frames are in ${frames}`)
  }

  // 6. a pane dragged onto another's lower edge
  const from = await page.locator('.slot:visible header .title', { hasText: /^agent$/i }).first().boundingBox()
  const to = await page.locator('.slot:visible').nth(1).boundingBox()
  await page.mouse.move(from.x + 10, from.y + 5)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width * 0.5, to.y + to.height * 0.9, { steps: 10 })
  await wait(250)
  await grab('drag')
  await page.keyboard.press('Escape')
  await page.mouse.up()

  // 7. the folded rail
  await menu('sidebar')
  await wait(600)
  await grab('rail', { x: 0, y: 0, width: 80, height: 940 })
  server?.close()
}
