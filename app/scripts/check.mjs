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
//        shown window (`export const visible = true`) run one at a time. None needs one for full
//        screen: a hidden window plays it (see fullScreen below); with --show it is real.
//        --zoom=N (the window zoomed as by pressing ⌘+ N times; -N for ⌘-),
//        --tz=Area/City (the clock in that zone, as when started from a terminal with TZ set).
//        --for=a.ts,b.vue (only the scenarios that run these source files; paths from the repository's
//        root or from app/), --changed (the same for what git says has changed),
//        --map (records which source files each scenario runs: `npm run check:map`; see scenario-map.mjs).
//        `npm run check:skewed` runs them all both ways, unlike the usual setup the scenarios
//        were written in: what only shows at another zoom or in another zone.
// Screenshots and the state go to /tmp/yagura-check/<scenario>/. How far a run has come is written to
// .yagura/status/check.json at the repository's root as it goes (the contract in src/shared/status.ts),
// which the yagura in use shows in its status bar.
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspect } from 'node:util'
import assert from 'node:assert/strict'
import { pick, scriptReader, sourcesRun } from './scenario-map.mjs'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCENARIOS = join(APP, 'scripts', 'scenarios')
const OUT = '/tmp/yagura-check'
const ROOT = join(APP, '..')
const MAP = join(APP, 'scripts', 'scenario-map.json')
const STATUS = join(ROOT, '.yagura', 'status', 'check.json')
/** How long a finished run's result stays in the status bar. */
const RESULT_SHOWN = 10 * 60_000
// A bridge that says nothing, for scenarios that hand the window its events themselves: the real
// one starts a Claude session for /usage, which is slow, and its figures come in when they will.
const QUIET = join(OUT, 'quiet-bridge.mjs')
const { _electron } = createRequire(import.meta.url)(join(APP, 'node_modules', 'playwright-core'))

const args = process.argv.slice(2)
const flag = (f) => args.includes(f)
const names = args.filter((a) => !a.startsWith('--'))
const sandbox = flag('--sandbox')
const jobs = flag('--show') || flag('--keep') ? 1 : Number(args.find((a) => a.startsWith('--jobs='))?.slice(7) || 6)
const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const zoomSteps = Number(option('zoom') ?? 0)
const tz = option('tz')
const mapping = flag('--map')
// A zone of our own is kept by the app only when not started by an agent (it puts the Mac's zone back
// then, src/main/index.ts); the runner's own clock goes with it, so scenarios expect what the app shows.
if (tz) {
  process.env.TZ = tz
  delete process.env.CLAUDECODE
}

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
        panes[p] = { id: p, type, cwd: s.cwd ?? cwd, title: type === 'agent' ? 'agent' : type === 'term' ? 'shell' : type === 'diff' ? 'Changes' : type === 'team' ? 'Team' : type === 'council' ? 'Council' : 'web', ...(type === 'web' ? { url: 'about:blank' } : {}), ...(type === 'council' ? { council: { question: '', phase: 'idle', members: [], verdict: null, message: '', startedAt: null, endedAt: null } } : {}) }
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
  if (flag('--no-build') && !mapping) return
  // Recording what runs needs to know where each place in the bundle came from.
  execFileSync(join(APP, 'node_modules', '.bin', 'electron-vite'), ['build', ...(mapping ? ['--sourcemap'] : [])], { cwd: APP, stdio: ['ignore', 'ignore', 'inherit'] })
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
      // `export const kept = [event, …]` adds to what is on file.
      const kept = [{ ev: 'user', text: '（シナリオの会話）', notes: [], reviews: [], images: [] }, ...(scenario.kept ?? [])]
      if (p.type === 'agent') writeFileSync(join(state, 'transcripts', `${p.id}.jsonl`), kept.map((ev) => JSON.stringify({ ...ev, id: p.id }) + '\n').join(''))
    }
  }
  // ⌘+ / ⌘- are kept as a level (each press is half of one; a level is 1.2×) and the window starts at it.
  if (zoomSteps) writeFileSync(join(state, 'app-window.json'), JSON.stringify({ zoom: zoomSteps * 0.5 }))
  writeFileSync(join(state, 'config.json'), JSON.stringify({ new_tab: 'agent', agent: { kind: 'agent', model: 'default', mode: 'default' }, sound: false, notify: false, ...scenario.config }))
  const env = { ...process.env, ...(real ? {} : { YAGURA_BRIDGE: QUIET }), ...scenario.env, YAGURA_STATE_DIR: state, YAGURA_CWD: cwd }
  delete env.ELECTRON_RENDERER_URL
  if (!show) env.YAGURA_HIDDEN = '1'
  const app = await _electron.launch({ args: ['.'], cwd: APP, env })
  const page = await app.firstWindow()
  // The page acts as focused though its window is not (several run at once, none shown): the
  // pickers of a select answer keys only then.
  await (await page.context().newCDPSession(page)).send('Emulation.setFocusEmulationEnabled', { enabled: true })
  let coverage = null
  if (mapping) {
    // Counted from a fresh load, so what runs as the page starts is seen too.
    coverage = await page.context().newCDPSession(page)
    await coverage.send('Profiler.enable')
    await coverage.send('Profiler.startPreciseCoverage', { callCount: false, detailed: false })
    await page.reload()
  }
  await page.waitForSelector('.sidebar', { timeout: 15000 })
  await page.waitForTimeout(800)
  return { app, page, dir, state, cwd, ws, coverage }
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
    /**
     * Goes in or out of full screen and waits until macOS is done (the animation takes a varying time).
     * A hidden window only plays it: the window says it went in or out, as macOS would have it say, and the
     * page hears of it the same way. Real full screen moves to a Space of its own and takes the user's screen.
     */
    async fullScreen(on) {
      const played = await app.evaluate(({ BrowserWindow }, v) => {
        const w = BrowserWindow.getAllWindows()[0]
        if (w.isVisible()) return void w.setFullScreen(v)
        w.emit(v ? 'enter-full-screen' : 'leave-full-screen')
        return true
      }, on)
      if (played) return void (await page.waitForTimeout(200))
      for (let i = 0; i < 50 && (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())) !== on; i++) await page.waitForTimeout(200)
      await page.waitForTimeout(800)
    },
    /** Runs in the main process, with Electron's module. */
    main: (fn, arg) => app.evaluate(fn, arg),
  }
}

/** What each scenario ran, while mapping; and how the bundle's places are read back to source files. */
const ran = {}
const readScript = scriptReader(ROOT)

/** How far the run has come, for the status bar of the yagura in use (and anyone waiting on it). */
const progress = { total: 0, done: 0, failed: [], running: [], note: '', endedAt: null }
function tellProgress(change = {}) {
  Object.assign(progress, change)
  const { total, done, failed, note, endedAt } = progress
  const status = {
    version: 1,
    label: note ? `${note} check` : 'Check',
    state: endedAt === null ? 'running' : failed.length ? 'failed' : 'passed',
    detail: endedAt === null ? (failed.length ? `${failed.length} failed` : '') : failed.length ? `${failed.join(', ')} of ${total}` : `${total} scenarios`,
    progress: { done, total: Math.max(1, total) },
    pid: process.pid,
    updatedAt: Date.now(),
    // A finished run's result is shown for a while, then goes: the next change needs a run of its own.
    ...(endedAt === null ? {} : { until: endedAt + RESULT_SHOWN }),
  }
  try {
    mkdirSync(dirname(STATUS), { recursive: true })
    // Whole or not at all: a reader never sees half a file.
    writeFileSync(`${STATUS}.tmp`, JSON.stringify(status))
    renameSync(`${STATUS}.tmp`, STATUS)
  } catch {
    // Nobody is told; the run goes on.
  }
}

async function run(name) {
  const out = []
  tellProgress({ running: [...progress.running, name] })
  const ok = await held.run(out, () => attempt(name))
  console.log(out.join('\n'))
  tellProgress({ running: progress.running.filter((n) => n !== name), done: progress.done + 1, failed: ok ? progress.failed : [...progress.failed, name] })
  return ok
}

/** The files git says have changed (from the repository's root): edited, staged, and new. */
function changedFiles() {
  const out = execFileSync('git', ['-C', ROOT, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' })
  return out.split('\n').filter(Boolean).map((l) => l.slice(3).split(' -> ').pop().replace(/^"|"$/g, ''))
}

/** The scenarios a `--for` or `--changed` run is narrowed to, said aloud; null when the run is not narrowed. */
function narrowed(all) {
  const given = option('for')
  if (given === undefined && !flag('--changed')) return null
  const files = given !== undefined ? given.split(',').filter(Boolean).map((f) => (existsSync(join(ROOT, f)) || !existsSync(join(APP, f)) ? f : `app/${f}`)) : changedFiles()
  const map = existsSync(MAP) ? JSON.parse(readFileSync(MAP, 'utf8')) : null
  const got = pick(map, files, all)
  console.log(got.all ? `Running all ${all.length} scenarios: ${got.why[0]}` : `Running ${got.names.length} of ${all.length} scenarios for ${files.length} changed file${files.length === 1 ? '' : 's'}`)
  if (!got.all) for (const line of got.why) console.log(`  ${line}`)
  return got.names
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
  if (inst.coverage) {
    // Whatever the scenario's end: what ran, ran.
    const taken = await inst.coverage.send('Profiler.takePreciseCoverage').catch(() => null)
    if (taken) ran[name] = sourcesRun(taken.result, readScript)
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
  const list = names.length ? names : (mapping ? null : narrowed(offline)) ?? offline
  if (!list.length) return void console.log('No scenario runs what changed: nothing to check')
  tellProgress({ total: list.length, note: mapping ? 'Mapping' : zoomSteps || tz ? 'Skewed' : '' })
  if (zoomSteps || tz) console.log(`Checking${zoomSteps ? ` with the window zoomed ${zoomSteps > 0 ? '+' : ''}${zoomSteps} (${(1.2 ** (zoomSteps * 0.5)).toFixed(3)}×)` : ''}${tz ? ` in ${tz}` : ''}`)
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
  tellProgress({ endedAt: Date.now(), running: [] })
  if (mapping && !names.length) {
    // Every source file of the page's bundle, so a file no scenario runs is told from one the map never saw.
    const assets = join(APP, 'out', 'renderer', 'assets')
    const sources = new Set()
    for (const f of readdirSync(assets).filter((f) => f.endsWith('.js'))) for (const s of readScript(`file://${join(assets, f)}`)?.sources ?? []) sources.add(s)
    writeFileSync(MAP, JSON.stringify({ sources: [...sources].sort(), files: Object.fromEntries(Object.keys(ran).sort().map((n) => [n, ran[n]])) }, null, 1) + '\n')
    console.log(`Wrote ${MAP}: ${Object.keys(ran).length} scenarios, ${sources.size} source files`)
  }
  process.exitCode = failed ? 1 : 0
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => ((process.exitCode = 1), console.error(e)))
