// Runs the app as a separate instance, on a state folder of its own, so a change can be
// seen working without touching the workspace in use.
//
//   npm run check                    every scenario in scripts/scenarios, window hidden
//   npm run check -- tabs spaces     only these
//   npm run sandbox                  a window to try things by hand (fresh state)
//   npm run sandbox -- subagents     the same, set up as that scenario sets it up
//
// Flags: --no-build (use out/ as it is), --show (show the window while checking),
//        --keep (leave the window open after a scenario, until it is closed),
//        --jobs=N (instances at once; default 6, 1 with --show/--keep). Scenarios with a
//        shown window (`export const visible = true`, full screen) run one at a time.
// Screenshots and the state go to /tmp/yagura-check/<scenario>/.
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import assert from 'node:assert/strict'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCENARIOS = join(APP, 'scripts', 'scenarios')
const OUT = '/tmp/yagura-check'
// A bridge that says nothing, for scenarios that hand the window its events themselves: the real
// one starts a Claude session for /usage, which is slow, and its figures come in when they will.
const QUIET = join(OUT, 'quiet-bridge.mjs')
const { _electron } = createRequire(import.meta.url)(join(APP, 'node_modules', 'playwright-core'))

const args = process.argv.slice(2)
const flag = (f) => args.includes(f)
const names = args.filter((a) => !a.startsWith('--'))
const sandbox = flag('--sandbox')
const jobs = flag('--show') || flag('--keep') ? 1 : Number(args.find((a) => a.startsWith('--jobs='))?.slice(7) || 6)

// Scenarios run side by side; what one prints is held and printed with its result, in one piece.
const held = new AsyncLocalStorage()
for (const k of ['log', 'error']) {
  const orig = console[k].bind(console)
  console[k] = (...a) => {
    const buf = held.getStore()
    if (buf) buf.push(a.map((x) => (typeof x === 'string' ? x : inspect(x))).join(' '))
    else orig(...a)
  }
}

/** A workspace from a short description: `[{ name, branch?, tabs: [['web'], ['agent', 'term']] }]`. */
export function workspace(spaces, { active = 0, folded = false } = {}, cwd) {
  const panes = {}
  let seq = 0
  const id = () => `p${++seq}`
  const out = spaces.map((s) => {
    const sid = id()
    const tabs = s.tabs.map((kinds, ti) => {
      const ids = kinds.map((k) => {
        const p = id()
        const type = k === 'shell' ? 'term' : k
        panes[p] = { id: p, type, cwd: s.cwd ?? cwd, title: type === 'agent' ? 'agent' : type === 'term' ? 'shell' : type === 'diff' ? 'Changes' : 'web', ...(type === 'web' ? { url: 'about:blank' } : {}) }
        return p
      })
      // Panes side by side, in a row.
      let layout = { pane: ids[ids.length - 1] }
      for (let i = ids.length - 2; i >= 0; i--) layout = { dir: 'row', ratio: 1 / (ids.length - i), a: { pane: ids[i] }, b: layout }
      return { id: id(), layout, focus: ids[0], zoom: false, ...(s.tabNames?.[ti] ? { name: s.tabNames[ti] } : {}) }
    })
    return { id: sid, name: s.name, cwd: s.cwd ?? cwd, branch: s.branch ?? null, tabs, active: 0 }
  })
  return { spaces: out, panes, active, seq: seq + 1, sidebarFolded: folded }
}

function build() {
  if (flag('--no-build')) return
  execFileSync(join(APP, 'node_modules', '.bin', 'electron-vite'), ['build'], { cwd: APP, stdio: ['ignore', 'ignore', 'inherit'] })
}

async function load(name) {
  const file = join(SCENARIOS, `${name}.mjs`)
  if (!existsSync(file)) throw new Error(`No such scenario: ${name} (scripts/scenarios/${name}.mjs)`)
  return import(file)
}

/** Starts an instance on a fresh state folder laid out as the scenario says. */
async function launch(name, scenario, show, real = scenario.live) {
  const dir = join(OUT, name)
  rmSync(dir, { recursive: true, force: true })
  const state = join(dir, 'state')
  const cwd = join(dir, 'w')
  mkdirSync(join(state, 'transcripts'), { recursive: true })
  mkdirSync(cwd, { recursive: true })
  for (const [file, body] of Object.entries(scenario.files ?? {})) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), body)
  }
  const ws = typeof scenario.workspace === 'function' ? scenario.workspace(cwd) : scenario.workspace
  if (ws) {
    writeFileSync(join(state, 'app-workspace.json'), JSON.stringify(ws))
    // An agent pane with a conversation on file waits for a message before it starts a session.
    for (const p of Object.values(ws.panes)) {
      if (p.type === 'agent') writeFileSync(join(state, 'transcripts', `${p.id}.jsonl`), JSON.stringify({ ev: 'user', id: p.id, text: '（シナリオの会話）', notes: [], reviews: [], images: [] }) + '\n')
    }
  }
  writeFileSync(join(state, 'config.json'), JSON.stringify({ new_tab: 'agent', agent: { kind: 'agent', model: 'default', mode: 'default' }, sound: false, notify: false, ...scenario.config }))
  const env = { ...process.env, ...(real ? {} : { YAGURA_BRIDGE: QUIET }), ...scenario.env, YAGURA_STATE_DIR: state, YAGURA_CWD: cwd }
  delete env.ELECTRON_RENDERER_URL
  if (!show) env.YAGURA_HIDDEN = '1'
  const app = await _electron.launch({ args: ['.'], cwd: APP, env })
  const page = await app.firstWindow()
  // The page acts as focused though its window is not (several run at once, none shown): the
  // pickers of a select answer keys only then.
  await (await page.context().newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.waitForSelector('.sidebar', { timeout: 15000 })
  await page.waitForTimeout(800)
  return { app, page, dir, state, cwd, ws }
}

/** What a scenario is handed. */
function kit({ app, page, dir, state, cwd, ws }) {
  const firstAgent = ws && Object.values(ws.panes).find((p) => p.type === 'agent')?.id
  const shots = []
  return {
    app,
    page,
    dir,
    cwd,
    assert,
    ws,
    wait: (ms) => page.waitForTimeout(ms),
    /** Saves a screenshot (of a part, given a clip) and lists it at the end. */
    async shot(label, clip) {
      const path = join(dir, `${label}.png`)
      await page.screenshot({ path, ...(clip ? { clip } : {}) })
      shots.push(path)
      return path
    },
    shots,
    /** Hands the window an event as if the bridge sent it; to the first agent pane unless `id` says. */
    send: (ev) => app.evaluate(({ BrowserWindow }, e) => BrowserWindow.getAllWindows()[0].webContents.send('bridge:event', e), { id: firstAgent, ...ev }),
    /** The workspace and the settings as last saved. */
    saved: async () => (await page.waitForTimeout(500), JSON.parse(readFileSync(join(state, 'app-workspace.json'), 'utf8'))),
    config: () => JSON.parse(readFileSync(join(state, 'config.json'), 'utf8')),
    /** Runs `fn` (which asserts) until it passes, for up to 3s: for what is saved a moment later. */
    async eventually(fn) {
      for (const end = Date.now() + 3000; ; await page.waitForTimeout(50)) {
        try {
          return await fn()
        } catch (e) {
          if (Date.now() > end) throw e
        }
      }
    },
    /** Does what a menu item (or its shortcut) does: `menu('move', 'right')`. Tests cannot press the app menu's keys. */
    menu: (action, arg) => app.evaluate(({ BrowserWindow }, [a, x]) => BrowserWindow.getAllWindows()[0].webContents.send('menu', a, x), [action, arg]),
    /** Goes in or out of full screen and waits until macOS is done (the animation takes a varying time). */
    async fullScreen(on) {
      await app.evaluate(({ BrowserWindow }, v) => BrowserWindow.getAllWindows()[0].setFullScreen(v), on)
      for (let i = 0; i < 50 && (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())) !== on; i++) await page.waitForTimeout(200)
      await page.waitForTimeout(800)
    },
    /** Runs in the main process, with Electron's module. */
    main: (fn, arg) => app.evaluate(fn, arg),
  }
}

async function run(name) {
  const out = []
  const ok = await held.run(out, () => attempt(name))
  console.log(out.join('\n'))
  return ok
}

async function attempt(name) {
  const scenario = await load(name)
  const started = Date.now()
  const inst = await launch(name, scenario, flag('--show') || flag('--keep') || scenario.visible)
  const t = kit(inst)
  let ok = true
  try {
    await scenario.default(t)
  } catch (e) {
    ok = false
    await t.shot('failed').catch(() => {})
    console.error(`  ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n  ')}`)
  }
  console.log(`${ok ? '✓' : '✗'} ${name}  ${((Date.now() - started) / 1000).toFixed(1)}s`)
  for (const s of t.shots) console.log(`    ${s}`)
  if (flag('--keep')) await new Promise((r) => inst.app.on('close', r))
  else await inst.app.close()
  return ok
}

async function main() {
  build()
  mkdirSync(OUT, { recursive: true })
  writeFileSync(QUIET, "process.stdin.on('end', () => process.exit()).resume()\n")
  if (sandbox) {
    const name = names[0]
    const scenario = name ? await load(name) : { workspace: (cwd) => workspace([{ name: 'sandbox', tabs: [['agent']] }], {}, cwd) }
    const inst = await launch(`sandbox${name ? '-' + name : ''}`, { ...scenario, config: { sound: true, ...scenario.config } }, true, true)
    if (name && scenario.setup) await scenario.setup(kit(inst))
    console.log(`Opened a separate instance (state: ${inst.state}). Close its window to end.`)
    await new Promise((r) => inst.app.on('close', r))
    return
  }
  const all = readdirSync(SCENARIOS).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort()
  // Scenarios that talk to Claude for real (`export const live = true`) run only when named.
  const offline = []
  // So do ones that only make pictures (`export const manual = true`).
  for (const n of all) {
    const sc = await load(n)
    if (!sc.live && !sc.manual) offline.push(n)
  }
  const list = names.length ? names : offline
  const started = Date.now()
  const shown = []
  const hidden = []
  for (const n of list) ((await load(n)).visible ? shown : hidden).push(n)
  let failed = 0
  const queue = [...hidden]
  const worker = async () => {
    for (let n; (n = queue.shift()); ) if (!(await run(n))) failed++
  }
  // A shown window takes the screen (full screen moves to a Space of its own): one at a time,
  // beside the hidden ones.
  const shownLane = async () => {
    for (const n of shown) if (!(await run(n))) failed++
  }
  await Promise.all([shownLane(), ...Array.from({ length: Math.min(jobs, queue.length) }, worker)])
  console.log(`${((Date.now() - started) / 1000).toFixed(1)}s`)
  console.log(failed ? `${failed} / ${list.length} failed` : `all ${list.length} passed`)
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => ((process.exitCode = 1), console.error(e)))
