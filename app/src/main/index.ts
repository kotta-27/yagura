// yagura app, main process: owns the agent bridge, the terminals and the saved state,
// so a window can close (or reload) and find everything still running.
import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, protocol, shell, webContents } from 'electron'
import type { MenuItemConstructorOptions, WebContents } from 'electron'
import { execFileSync, spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { watchStatus } from './status.ts'
import { sourceOf } from '../shared/pick.ts'
import type { PickedElement, PickedSource } from '../shared/pick.ts'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import * as pty from 'node-pty'
import { themeById } from '../shared/themes'
import { actInPage, setRecordingsDir } from './browser'
import { bridgeLaunch, bridgeStopped } from './bundle'
import { RefLookup } from './github'
import { LOGIN_PROBE, parseLogin, timeZoneFor } from './login'
import { childEnvOf, run } from './proc'
import type { AppCommand, BrowserRequest, Command } from '../../../bridge/src/protocol.ts'

// Tests point this elsewhere, so they never touch the real layout and settings.
const STATE_DIR = process.env.YAGURA_STATE_DIR ?? join(homedir(), '.yagura')
const IMAGE_DIR = join(tmpdir(), 'yagura-images')
/** Files as they were before an agent first edited them; kept as long as the agent's pane. */
const BASELINE_DIR = join(STATE_DIR, 'baselines')
/** Each agent pane's conversation as the events that built it, so it is still there after a quit. */
const TRANSCRIPT_DIR = join(STATE_DIR, 'transcripts')
mkdirSync(STATE_DIR, { recursive: true })
mkdirSync(TRANSCRIPT_DIR, { recursive: true })
/** Agents' recordings of a preview (pictures and a player), the newest few kept. */
setRecordingsDir(join(STATE_DIR, 'recordings'))
mkdirSync(IMAGE_DIR, { recursive: true })
// A separate state directory is a separate app as far as Electron is concerned
// (its own lock, so a test never collides with the real one).
if (process.env.YAGURA_STATE_DIR) app.setPath('userData', join(STATE_DIR, 'electron'))

/** The folder yagura was started for: given outright, or where the command was run. */
const LAUNCH_DIR = process.env.YAGURA_CWD ?? process.env.INIT_CWD ?? null
/** Whether the launch folder's space is still to be opened: once, on the first load, not on every reload of the page. */
let launchPending = LAUNCH_DIR !== null

// One yagura per user: starting it again brings the window forward and opens that folder's space.
if (!app.requestSingleInstanceLock({ cwd: LAUNCH_DIR })) {
  app.quit()
  process.exit(0)
}

/**
 * The login shell's PATH (launched from Finder, the app has a bare one) and TZ. Asked without the
 * TZ we were given, so that what comes back is the profile's, not ours echoed.
 */
function askLoginShell(): { path?: string; tz?: string | null } {
  try {
    const { TZ: _given, ...env } = process.env
    const out = execFileSync(process.env.SHELL ?? '/bin/zsh', ['-ilc', LOGIN_PROBE], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
    })
    return parseLogin(out)
  } catch {
    return {}
  }
}
const login = askLoginShell()
const PATH = login.path || process.env.PATH || ''
// Started by an agent (Claude Code's shell sets TZ=UTC), times would all be shown in UTC: the
// login shell's zone instead. Before any window or child process starts, so all of them get it.
const zone = timeZoneFor(process.env, login.tz)
if (zone === null) delete process.env.TZ
else if (zone !== undefined) process.env.TZ = zone

/** The environment children see: the real PATH, and nothing that describes another host program (proc.ts). */
const childEnv = (extra: Record<string, string | undefined> = {}) => childEnvOf(process.env, PATH, extra)

let win: BrowserWindow | null = null
const toWindow = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

// ── saved state ─────────────────────────────────────────────

function readJson<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(join(STATE_DIR, name), 'utf8')) as T
  } catch {
    return fallback
  }
}
const writeJson = (name: string, value: unknown) => writeFileSync(join(STATE_DIR, name), JSON.stringify(value, null, 2) + '\n')

// ── agent bridge ────────────────────────────────────────────

type BridgeEvent = { ev: string; id?: string | null; [k: string]: unknown }

/** Every event of each agent, replayed to a window that opens later. Streamed deltas are not kept. */
const agentLogs = new Map<string, BridgeEvent[]>()
const shared: { usage: unknown[]; usageAt: number | null; models: unknown[]; localModels: unknown[]; commands: unknown[] } = { usage: [], usageAt: null, models: [], localModels: [], commands: [] }
let bridge: ChildProcessWithoutNullStreams | null = null
let bridgeError: string | null = null

/** Conversations read back from disk whose sessions have not been started again yet. */
const dormantLogs = new Map<string, BridgeEvent[]>()
const MAX_KEPT_EVENTS = 4000
const MAX_KEPT_RESULT = 20000

const transcriptOf = (id: string) => join(TRANSCRIPT_DIR, `${id.replace(/[^\w-]/g, '')}.jsonl`)

function record(ev: BridgeEvent) {
  if (!ev.id || ev.ev === 'delta') return
  // A conversation from before the quit, not started again, still keeps what is done in its pane (a shell command).
  const log = agentLogs.get(ev.id) ?? dormantLogs.get(ev.id)
  if (!log) return
  log.push(ev)
  // On disk a long output is cut: the conversation should come back, not every byte a command printed.
  const text = ev.ev === 'tool_result' && typeof ev.text === 'string' && ev.text.length > MAX_KEPT_RESULT ? ev.text.slice(0, MAX_KEPT_RESULT) + '\n… (truncated when saved)' : ev.text
  try {
    appendFileSync(transcriptOf(ev.id), JSON.stringify(text === ev.text ? ev : { ...ev, text }) + '\n')
  } catch {
    // A conversation that cannot be saved still runs.
  }
}

/** Reads a saved conversation; a line cut short by a crash is skipped. */
function readTranscript(id: string): BridgeEvent[] {
  let lines: string[]
  try {
    lines = readFileSync(transcriptOf(id), 'utf8').split('\n')
  } catch {
    return []
  }
  const events: BridgeEvent[] = []
  for (const line of lines) {
    if (!line) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      // skipped
    }
  }
  if (events.length > MAX_KEPT_EVENTS) {
    const kept = events.slice(-MAX_KEPT_EVENTS)
    writeFileSync(transcriptOf(id), kept.map((e) => JSON.stringify(e)).join('\n') + '\n')
    return kept
  }
  return events
}

/** Forgets what was kept for panes that no longer exist. */
function sweepKept(paneIds: Set<string>) {
  for (const name of readdirSync(TRANSCRIPT_DIR)) {
    if (!paneIds.has(name.replace(/\.jsonl$/, ''))) rmSync(join(TRANSCRIPT_DIR, name), { force: true })
  }
  if (!existsSync(BASELINE_DIR)) return
  for (const name of readdirSync(BASELINE_DIR)) {
    if (!paneIds.has(name.replace(/-\d+$/, ''))) rmSync(join(BASELINE_DIR, name), { recursive: true, force: true })
  }
}

function forgetKept(id: string) {
  dormantLogs.delete(id)
  rmSync(transcriptOf(id), { force: true })
  if (!existsSync(BASELINE_DIR)) return
  for (const name of readdirSync(BASELINE_DIR)) {
    if (name.replace(/-\d+$/, '') === id) rmSync(join(BASELINE_DIR, name), { recursive: true, force: true })
  }
}

function startBridge() {
  const run = bridgeLaunch({
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    env: process.env,
  })
  const child = spawn(run.command, run.args, { env: childEnv(run.env), stdio: ['pipe', 'pipe', 'pipe'] })
  bridge = child
  // What it last said on stderr: the reason, when it stops.
  const said: string[] = []
  // Gone: every agent waiting on it is told why, and so is a window opened later.
  const down = (message: string) => {
    if (bridge === child) bridge = null
    if (bridgeError) return
    bridgeError = message
    toWindow('bridge:event', { ev: 'bridge_down', message })
  }
  child.on('error', (err) => down(`Couldn't start the bridge: ${err.message}`))
  child.stderr.on('data', (d) => {
    said.push(...String(d).split('\n').filter((l) => l.trim()))
    said.splice(0, Math.max(0, said.length - 30))
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    let ev: BridgeEvent
    try {
      ev = JSON.parse(line)
    } catch {
      return
    }
    if (ev.ev === 'usage') {
      shared.usage = ev.items as unknown[]
      shared.usageAt = Date.now()
    }
    // Lists with an empty id come from the bridge's own session and serve every agent.
    if (ev.ev === 'models' && !ev.id) shared.models = ev.list as unknown[]
    if (ev.ev === 'local_models') shared.localModels = ev.list as unknown[]
    if (ev.ev === 'commands' && !ev.id) shared.commands = ev.list as unknown[]
    // An agent wants something done in its preview: the page knows which pane that is. Not kept,
    // so a reopened window never does it again.
    if (ev.ev === 'browser') {
      if (!win || win.isDestroyed()) toBridge({ cmd: 'browser_result', id: String(ev.id), reqId: String(ev.reqId), ok: false, text: 'The yagura window is closed, so there is no preview to use' })
      else toWindow('bridge:event', ev)
      return
    }
    record(ev)
    toWindow('bridge:event', ev)
  })
  child.on('exit', (code, signal) => down(bridgeStopped(said, code, signal)))
}

function toBridge(cmd: Command) {
  if (bridge) return void bridge.stdin.write(JSON.stringify(cmd) + '\n')
  // Nobody to hear it: an agent being started or written to learns why at once.
  if ((cmd.cmd === 'spawn' || cmd.cmd === 'send') && cmd.id) {
    toWindow('bridge:event', { ev: 'error', id: cmd.id, message: bridgeError ?? 'The bridge is not running. Restart yagura' })
  }
}

/** What tests read of the answers given to an agent's browser tools (the bridge's side is out of their reach). */
const testBrowserReplies: Record<string, unknown>[] = []
if (process.env.YAGURA_HIDDEN) (globalThis as { yaguraBrowserReplies?: unknown }).yaguraBrowserReplies = testBrowserReplies

ipcMain.handle('agent', (_e, cmd: AppCommand) => {
  if (cmd.cmd === 'spawn') {
    if (cmd.keep) {
      // A conversation from before the quit goes on: its events stay, and a mark says where the app stopped.
      agentLogs.set(cmd.id, dormantLogs.get(cmd.id) ?? readTranscript(cmd.id))
      dormantLogs.delete(cmd.id)
      record({ ev: 'restored', id: cmd.id })
    } else {
      forgetKept(cmd.id)
      agentLogs.set(cmd.id, [])
    }
    cmd.baseline = join(BASELINE_DIR, `${cmd.id}-${Date.now()}`)
  }
  // What the user did is part of the story a reopened window replays.
  if (cmd.cmd === 'send') {
    // `shown` is what was typed; `text` also carries the notes of picked page areas.
    const ev = { ev: 'user', id: cmd.id, text: cmd.shown ?? cmd.text, notes: cmd.notes ?? [], reviews: cmd.reviews ?? [], images: cmd.images ?? [] }
    record(ev)
    toWindow('bridge:event', ev)
  }
  if (cmd.cmd === 'permission') {
    const ev = { ev: 'permission_answered', id: cmd.id, reqId: cmd.reqId, allow: cmd.allow, message: cmd.message ?? null }
    record(ev)
    toWindow('bridge:event', ev)
  }
  if (cmd.cmd === 'browser_result' && process.env.YAGURA_HIDDEN) testBrowserReplies.push(cmd)
  if (cmd.cmd === 'close') {
    agentLogs.delete(cmd.id)
    forgetKept(cmd.id)
  }
  toBridge(cmd)
})

// ── shell commands typed in an agent's input (`!ls`) ────────

/** Most of a command's output kept in the conversation (its end, where the result usually is). */
const MAX_SHELL_OUTPUT = 20000
const shellRuns = new Map<string, ChildProcessWithoutNullStreams>()
let shellSeq = 0

/** Says what happened to the agent's conversation, as the bridge's events do: kept, and shown. */
function tell(ev: BridgeEvent) {
  record(ev)
  toWindow('bridge:event', ev)
}

/**
 * Runs a command in the agent's folder, in the user's shell. Output is shown as it comes, and the
 * whole of it (its end, if long) is kept with the conversation once it exits.
 */
ipcMain.handle('shell:run', (_e, id: string, command: string, cwd: string) => {
  const runId = `s${Date.now()}-${shellSeq++}`
  const started = Date.now()
  tell({ ev: 'shell_start', id, runId, command, at: started })
  let output = ''
  let child: ChildProcessWithoutNullStreams
  try {
    // Its own process group, so stopping it stops what it started too (a dev server under npm).
    child = spawn(process.env.SHELL ?? '/bin/zsh', ['-c', command], {
      cwd: existsSync(cwd) ? cwd : homedir(),
      env: childEnv({ TERM: 'dumb', NO_COLOR: '1', YAGURA: '1' }),
      detached: true,
    })
  } catch (err) {
    tell({ ev: 'shell_done', id, runId, output: String(err), code: null, ms: 0 })
    return runId
  }
  shellRuns.set(runId, child)
  child.stdin.end()
  const take = (chunk: Buffer) => {
    const text = chunk.toString('utf8')
    output = (output + text).slice(-MAX_SHELL_OUTPUT * 5)
    toWindow('bridge:event', { ev: 'shell_output', id, runId, text })
  }
  child.stdout.on('data', take)
  child.stderr.on('data', take)
  const end = (code: number | null, signal?: string | null, error?: string) => {
    if (!shellRuns.delete(runId)) return
    const kept = output.length > MAX_SHELL_OUTPUT ? `… (${output.length - MAX_SHELL_OUTPUT} characters before this left out)\n${output.slice(-MAX_SHELL_OUTPUT)}` : output
    tell({ ev: 'shell_done', id, runId, output: kept + (error ? `\n${error}` : ''), code, signal: signal ?? null, ms: Date.now() - started })
  }
  child.on('error', (err) => end(null, null, err.message))
  child.on('close', (code, signal) => end(code, signal))
  return runId
})

ipcMain.on('shell:stop', (_e, runId: string) => {
  const child = shellRuns.get(runId)
  if (!child?.pid) return
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
})

// ── terminals ───────────────────────────────────────────────

type Term = { proc: pty.IPty; buffer: string; cwd: string; title: string }
const terms = new Map<string, Term>()
const BUFFER_MAX = 400_000

ipcMain.handle('pty:create', (_e, o: { id: string; cwd: string; cols: number; rows: number }) => {
  const existing = terms.get(o.id)
  if (existing) return { buffer: existing.buffer, title: existing.title }
  const shellPath = process.env.SHELL ?? '/bin/zsh'
  const proc = pty.spawn(shellPath, ['-l'], {
    name: 'xterm-256color',
    cols: Math.max(2, o.cols),
    rows: Math.max(2, o.rows),
    cwd: existsSync(o.cwd) ? o.cwd : homedir(),
    env: childEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'yagura', YAGURA: '1' }),
  })
  const term: Term = { proc, buffer: '', cwd: o.cwd, title: basename(shellPath) }
  terms.set(o.id, term)
  proc.onData((data) => {
    term.buffer = (term.buffer + data).slice(-BUFFER_MAX)
    toWindow('pty:data', o.id, data)
    // The program in front names the tab (zsh, vim, claude ...).
    const title = proc.process
    if (title && title !== term.title) {
      term.title = title
      toWindow('pty:title', o.id, title)
    }
  })
  proc.onExit(() => {
    if (terms.get(o.id) === term) terms.delete(o.id)
    toWindow('pty:exit', o.id)
  })
  return { buffer: '', title: term.title }
})
ipcMain.on('pty:write', (_e, id: string, data: string) => terms.get(id)?.proc.write(data))
ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => {
  try {
    terms.get(id)?.proc.resize(Math.max(2, cols), Math.max(2, rows))
  } catch {
    // the process may have just exited
  }
})
/** The programs running in front of their shells (a server, `sleep`, vim): what closing would stop. */
ipcMain.handle('pty:busy', (_e, ids: string[]) => {
  const shells = new Set(['zsh', 'bash', 'fish', 'sh', 'dash', 'tcsh', 'ksh', 'nu', basename(process.env.SHELL ?? 'zsh')])
  return ids.flatMap((id) => {
    const front = terms.get(id)?.proc.process?.replace(/^-/, '')
    return front && !shells.has(front) ? [front] : []
  })
})
ipcMain.on('pty:kill', (_e, id: string) => {
  const t = terms.get(id)
  terms.delete(id)
  t?.proc.kill()
})

// ── files, git, pictures ────────────────────────────────────

ipcMain.handle('state', () => {
  const workspace = readJson<{ panes?: Record<string, { type?: string }> } | null>('app-workspace.json', null)
  const agentPanes = Object.entries(workspace?.panes ?? {}).filter(([, p]) => p.type === 'agent').map(([id]) => id)
  sweepKept(new Set([...agentPanes, ...agentLogs.keys()]))
  for (const id of agentPanes) {
    if (agentLogs.has(id) || dormantLogs.has(id)) continue
    const events = readTranscript(id)
    if (events.length) dormantLogs.set(id, events)
  }
  const state = stateFor(workspace)
  launchPending = false
  return state
})

const stateFor = (workspace: unknown) => ({
  fullscreen: !!win?.isFullScreen(),
  /** The zoom the page will load at (a level n is 1.2ⁿ). */
  zoom: 1.2 ** savedZoom(),
  agents: Object.fromEntries(agentLogs),
  /** Conversations from before the app last quit, shown until their sessions are started again. */
  dormant: Object.fromEntries(dormantLogs),
  terms: [...terms.keys()],
  shared,
  workspace,
  config: readJson<Record<string, unknown>>('config.json', {}),
  home: homedir(),
  cwd: LAUNCH_DIR ?? homedir(),
  /** Whether a folder was asked for (then its space is opened even if others were saved). */
  launched: launchPending,
  bridgeError,
})
ipcMain.on('workspace:save', (_e, value: unknown) => writeJson('app-workspace.json', value))
ipcMain.on('config:save', (_e, value: unknown) => {
  writeJson('config.json', value)
  win?.setBackgroundColor(themeById((value as { theme?: string } | null)?.theme).colors.ink)
})

let imageSeq = 0
ipcMain.handle('image:save', (_e, bytes: Uint8Array, ext: string) => {
  const path = join(IMAGE_DIR, `clip-${Date.now()}-${imageSeq++}.${ext.replace(/[^a-z0-9]/gi, '') || 'png'}`)
  writeFileSync(path, Buffer.from(bytes))
  return path
})

/**
 * Where each picked element is written, looked for in the working folder only (what the page says of its files
 * is the page's word: nothing outside the folder is read, and only a path and a line go back).
 */
ipcMain.handle('pick:sources', (_e, cwd: string, elements: PickedElement[]): (PickedSource | null)[] => {
  if (typeof cwd !== 'string' || !cwd.startsWith('/') || !Array.isArray(elements)) return []
  const inside = (rel: string) => {
    const path = join(cwd, rel)
    return path.startsWith(cwd + '/') ? path : null
  }
  const exists = (rel: string) => {
    const path = inside(rel)
    try {
      return !!path && statSync(path).isFile()
    } catch {
      return false
    }
  }
  const read = (rel: string) => {
    const path = inside(rel)
    try {
      // A source file, not a bundle: past this size it is not read for a line.
      return path && statSync(path).size < 1_000_000 ? readFileSync(path, 'utf8') : null
    } catch {
      return null
    }
  }
  return elements.slice(0, 8).map((el) => {
    try {
      return sourceOf(el, cwd, exists, read)
    } catch {
      return null
    }
  })
})

/** Cuts an area out of a web pane's page (CSS pixels) and saves it. */
ipcMain.handle('web:capture', async (_e, wcId: number, rect: { x: number; y: number; width: number; height: number }) => {
  const wc = webContents.fromId(wcId)
  if (!wc) return null
  // The area comes in the window's CSS pixels; the page's view counts in screen ones, which the window's zoom stretches.
  const z = win?.webContents.getZoomFactor() ?? 1
  rect = { x: rect.x * z, y: rect.y * z, width: rect.width * z, height: rect.height * z }
  const image = await wc.capturePage({
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  })
  const path = join(IMAGE_DIR, `pick-${Date.now()}-${imageSeq++}.png`)
  writeFileSync(path, image.toPNG())
  const size = image.getSize()
  return { path, width: size.width, height: size.height }
})

/** Does what an agent asked in a web pane's page (see browser.ts). */
ipcMain.handle('web:act', (e, wcId: number, req: BrowserRequest) =>
  actInPage(webContents.fromId(wcId), req, (mark) => !e.sender.isDestroyed() && e.sender.send('web:mark', wcId, mark)),
)

/**
 * How much a web pane's page is zoomed, as it is drawn: its pixel ratio against the screen's (the window's,
 * less the window's own zoom). Asked of the page, as getZoomFactor() gives the window's whether or not the
 * page follows it. 1 when the page cannot answer (still loading).
 */
async function pageZoomOf(wc: WebContents, host: WebContents): Promise<number> {
  const ratio = (w: WebContents) => Promise.race([w.executeJavaScript('devicePixelRatio') as Promise<number>, new Promise<number>((r) => setTimeout(() => r(NaN), 500))]).catch(() => NaN)
  const [page, window] = await Promise.all([ratio(wc), ratio(host)])
  const zoom = (page * host.getZoomFactor()) / window
  return Number.isFinite(zoom) && zoom > 0.2 && zoom < 5 ? zoom : 1
}

/** Lays a web pane's page out for another screen than the pane, drawn to scale; null goes back to the pane's own size. */
ipcMain.on('web:emulate', async (e, wcId: number, view: { width: number; height: number; scale: number; mobile: boolean } | null) => {
  const wc = webContents.fromId(wcId)
  if (!wc || wc.isDestroyed()) return
  if (!view) return wc.disableDeviceEmulation()
  // A page may be zoomed along with the window (Chromium keeps one zoom per host: a file:// page follows ⌘+,
  // a dev server's may not), so each of its CSS pixels takes more than a point: the screen is made that much
  // wider, and drawn that much smaller, for the page to be laid out at the width asked for (390 stays 390).
  const pageZoom = await pageZoomOf(wc, e.sender)
  if (wc.isDestroyed()) return
  const size = { width: Math.ceil(view.width * pageZoom), height: Math.ceil(view.height * pageZoom) }
  // The pane measured its room in the window's CSS pixels; the page is drawn in screen points. With the
  // window zoomed (⌘+ / ⌘-) those differ, and without this the page overflows the pane or falls short of it.
  const scale = (view.scale * e.sender.getZoomFactor()) / pageZoom
  // Always as a window of that size: Electron's "mobile" screen ignores the page's viewport meta
  // here and lays it out 980px wide, which is no phone at all.
  wc.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: size, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: size, scale })
})

/** A git command's output, trimmed; null if it failed. */
const git = (cwd: string, args: string[]) => run('git', ['-C', cwd, ...args], { env: childEnv() }).then((r) => (r.ok ? r.out.trim() : null))

ipcMain.handle('git:branch', (_e, cwd: string) => git(cwd, ['branch', '--show-current']))

// #123 in a conversation: the issue or pull request of the folder's GitHub repository (gh CLI).
const refs = new RefLookup((cmd, args, cwd, change) =>
  run(cmd, args, { cwd, env: childEnv(change), timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }).then((r) => ({ ok: r.ok, out: r.out.trim() })),
)
ipcMain.handle('gh:ref', (_e, cwd: string, n: number, repo?: string) =>
  typeof cwd === 'string' && cwd ? refs.get(cwd, Number(n), typeof repo === 'string' ? repo : undefined) : { error: 'No folder' },
)

/** Creates ~/.yagura/worktrees/<repo>/<name> on branch yagura/<name>. */
ipcMain.handle('git:worktree', async (_e, dir: string, name: string) => {
  const root = await git(dir, ['rev-parse', '--show-toplevel'])
  if (!root) return { error: 'Not a git repository' }
  const path = join(STATE_DIR, 'worktrees', basename(root), name)
  if (existsSync(path)) return { error: `Already exists: ${path}` }
  const branch = `yagura/${name}`
  const exists = (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])) !== null
  const made = await git(root, exists ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path])
  return made === null ? { error: "Couldn't create the worktree" } : { path, branch }
})

// ── notices ─────────────────────────────────────────────────

// Kept until dismissed, or the click on one would have nothing left to call.
const shownNotes = new Set<Notification>()
/** What tests read instead of looking at the screen: a hidden window shows no notifications. */
const testNotes: { title: string; body: string; pane: string }[] = []
;(globalThis as { yaguraNotes?: unknown }).yaguraNotes = testNotes

/** Tells the user, outside the window, that an agent wants them; a click goes to its pane. */
ipcMain.on('notify', (_e, n: { title: string; body: string; pane: string }) => {
  if (process.env.YAGURA_HIDDEN) return void testNotes.push(n)
  if (!Notification.isSupported()) return
  const note = new Notification({ title: n.title, body: n.body })
  shownNotes.add(note)
  note.on('click', () => {
    win?.show()
    win?.focus()
    toWindow('focus-pane', n.pane)
  })
  note.on('close', () => shownNotes.delete(note))
  note.show()
})
ipcMain.on('badge', (_e, count: number) => app.dock?.setBadge(count > 0 ? String(count) : ''))

// ── sounds ──────────────────────────────────────────────────
// Besides the app's own tones, the macOS alert sounds (and any the user put in ~/Library/Sounds)
// can say an agent is done. The page can't decode AIFF, so afplay plays them.

const SOUND_DIRS = [join(homedir(), 'Library/Sounds'), '/System/Library/Sounds']
const SOUND_EXT = /\.(aiff?|caf|wav|mp3|m4a)$/i
/** What tests read instead of listening. */
const testSounds: string[] = []
;(globalThis as { yaguraSounds?: unknown }).yaguraSounds = testSounds

function systemSounds(): { name: string; path: string }[] {
  const seen = new Map<string, string>()
  for (const dir of SOUND_DIRS) {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const f of names.sort()) if (SOUND_EXT.test(f)) {
      const name = f.replace(SOUND_EXT, '')
      if (!seen.has(name)) seen.set(name, join(dir, f))
    }
  }
  return [...seen].map(([name, path]) => ({ name, path }))
}
ipcMain.handle('sound:list', () => systemSounds().map((s) => s.name))
ipcMain.on('sound:play', (_e, name: string) => {
  const found = systemSounds().find((s) => s.name === name)
  if (!found) return
  if (process.env.YAGURA_HIDDEN) return void testSounds.push(name)
  spawn('afplay', [found.path], { stdio: 'ignore' }).on('error', () => {})
})

// ── files ───────────────────────────────────────────────────

const SKIPPED_DIRS = new Set(['node_modules', 'target', 'dist', 'out', 'build', '__pycache__'])
const MAX_LISTED_FILES = 20000
const fileLists = new Map<string, { at: number; files: string[] }>()

/** The files under a folder that has no git to ask, leaving out what is never typed by hand. */
function walkFiles(root: string): string[] {
  const files: string[] = []
  const queue: string[] = ['']
  while (queue.length && files.length < MAX_LISTED_FILES) {
    const dir = queue.shift()!
    let entries
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name) && rel.split('/').length < 9) queue.push(rel)
      } else if (e.isFile()) files.push(rel)
    }
  }
  return files
}

/** A folder's files, relative to it, for completing names in a message. */
ipcMain.handle('files:list', async (_e, cwd: string) => {
  const hit = fileLists.get(cwd)
  if (hit && Date.now() - hit.at < 10_000) return hit.files
  const listed = await gitOut(cwd, ['ls-files', '-co', '--exclude-standard'])
  const files = (listed === null ? walkFiles(cwd) : listed.split('\n').filter(Boolean)).slice(0, MAX_LISTED_FILES)
  fileLists.set(cwd, { at: Date.now(), files })
  return files
})

// ── changes ─────────────────────────────────────────────────

/** A git command's whole output (paths as they are, not quoted), for diffs; null unless it exits with one of `ok` (`git diff --no-index` exits 1 when the two sides differ). */
const gitOut = (cwd: string, args: string[], ok: number[] = [0]) =>
  run('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], { env: childEnv(), maxBuffer: 48 * 1024 * 1024, okCodes: ok }).then((r) => (r.ok ? r.out : null))

/** Maps over a list a few at a time, so a folder full of new files does not start hundreds of processes at once. */
async function pooled<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** The branch a pull request would go into: the remote's default branch (origin/HEAD), else origin/main or origin/master. */
async function prBase(root: string): Promise<string | null> {
  const head = (await gitOut(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']))?.trim()
  if (head) return head
  for (const b of ['origin/main', 'origin/master']) {
    if ((await gitOut(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${b}`])) !== null) return b
  }
  return null
}
const MAX_NEW_FILES = 120
const MAX_NEW_FILE_BYTES = 400 * 1024

/** A repository's changes as one patch: what is not committed yet, or what the last commit did. */
ipcMain.handle('diff:git', async (_e, cwd: string, scope: 'work' | 'last' | 'pr') => {
  const top = await gitOut(cwd, ['rev-parse', '--show-toplevel'])
  if (top === null) return { repo: false, root: cwd, patch: '', note: '' }
  const root = top.trim()
  const head = (await gitOut(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])) !== null
  if (scope === 'last') {
    if (!head) return { repo: true, root, patch: '', note: 'No commits yet' }
    const shown = (await gitOut(root, ['show', '--no-color', '--no-ext-diff', '-M', '--format=%h %s (%an, %ar)', 'HEAD'])) ?? ''
    const cut = shown.indexOf('\n')
    return { repo: true, root, patch: shown.slice(cut + 1), note: shown.slice(0, cut) }
  }
  if (scope === 'pr') {
    if (!head) return { repo: true, root, patch: '', note: 'No commits yet' }
    const base = await prBase(root)
    if (!base) return { repo: true, root, patch: '', note: 'No remote default branch to compare with (origin/main or origin/master)' }
    // As a pull request shows it: the branch's commits since it left the base, not what the base gained since.
    const patch = (await gitOut(root, ['diff', '--no-color', '--no-ext-diff', '-M', `${base}...HEAD`])) ?? ''
    const ahead = Number((await gitOut(root, ['rev-list', '--count', `${base}..HEAD`]))?.trim() ?? 0)
    const behind = Number((await gitOut(root, ['rev-list', '--count', `HEAD..${base}`]))?.trim() ?? 0)
    const count = (n: number, what: string) => `${n} commit${n === 1 ? '' : 's'} ${what}`
    const note = `Against ${base} as last fetched · ${count(ahead, 'ahead')}${behind ? ` · ${count(behind, 'behind')}` : ''}`
    return { repo: true, root, patch, note }
  }
  const tracked = (await gitOut(root, ['diff', '--no-color', '--no-ext-diff', '-M', head ? 'HEAD' : EMPTY_TREE])) ?? ''
  const listed = ((await gitOut(root, ['ls-files', '--others', '--exclude-standard', '-z'])) ?? '').split('\0').filter(Boolean)
  const fresh = listed.slice(0, MAX_NEW_FILES)
  const parts = await pooled(fresh, 8, async (rel) => {
    try {
      if (statSync(join(root, rel)).size > MAX_NEW_FILE_BYTES) return `diff --git a/${rel} b/${rel}\nnew file mode 100644\nBinary files /dev/null and b/${rel} differ\n`
    } catch {
      return ''
    }
    return (await gitOut(root, ['diff', '--no-color', '--no-index', '--', '/dev/null', rel], [0, 1])) ?? ''
  })
  const note = listed.length > fresh.length ? `Showing the first ${fresh.length} new files (${listed.length - fresh.length} more)` : ''
  return { repo: true, root, patch: tracked + parts.join(''), note }
})

/** What agents changed, from the copies taken before their first edit of each file. */
ipcMain.handle('diff:files', async (_e, cwd: string, pairs: { path: string; snapshot: string | null }[]) => {
  const parts = await pooled(pairs, 8, async ({ path, snapshot }) => {
    const now = existsSync(path)
    if (!snapshot && !now) return ''
    // Only copies we took are read, whatever the page says.
    if (snapshot && !resolve(snapshot).startsWith(BASELINE_DIR + '/')) return ''
    const out = await gitOut(cwd, ['diff', '--no-color', '--no-index', '--', snapshot ?? '/dev/null', now ? path : '/dev/null'], [0, 1])
    if (!out) return ''
    // The patch names the copy; put the file's own name back.
    const inside = relative(cwd, path)
    const rel = inside.startsWith('..') ? path.replace(/^\//, '') : inside
    const body = out.slice(Math.max(0, out.search(/^(@@|Binary files)/m)))
    const head = [`diff --git a/${rel} b/${rel}`, ...(snapshot ? [] : ['new file mode 100644']), ...(now ? [] : ['deleted file mode 100644'])]
    if (body.startsWith('Binary')) return [...head, `Binary files a/${rel} and b/${rel} differ`, ''].join('\n')
    return [...head, `--- ${snapshot ? 'a/' + rel : '/dev/null'}`, `+++ ${now ? 'b/' + rel : '/dev/null'}`, body].join('\n')
  })
  return { repo: false, root: cwd, patch: parts.join(''), note: '' }
})

ipcMain.handle('dir:pick', async (_e, start: string) => {
  if (!win) return null
  const r = await dialog.showOpenDialog(win, { defaultPath: start, properties: ['openDirectory', 'createDirectory'] })
  return r.canceled ? null : r.filePaths[0]
})
ipcMain.handle('dir:exists', (_e, path: string) => existsSync(path))
ipcMain.on('open:path', (_e, path: string) => void shell.openPath(path))
ipcMain.on('open:url', (_e, url: string) => void shell.openExternal(url))

// ── window ──────────────────────────────────────────────────

// Local pictures (attachments, what tools read) reach the page through this scheme.
protocol.registerSchemesAsPrivileged([{ scheme: 'yagura-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])

// ── text size ──────────────────────────────────────────────
// ⌘+ / ⌘- / ⌘0 zoom the whole window, as a browser does; the level outlives the app.
// Kept in a file of its own: config.json is written whole by the page.

const ZOOM_FILE = 'app-window.json'
const ZOOM_STEP = 0.5
const ZOOM_MIN = -3
const ZOOM_MAX = 5

function savedZoom(): number {
  const z = readJson<{ zoom?: number }>(ZOOM_FILE, {}).zoom
  return typeof z === 'number' && z >= ZOOM_MIN && z <= ZOOM_MAX ? z : 0
}

/** Changes the window's zoom by a step (null: back to 100%), keeps it, and says the size. */
function zoomBy(step: number | null) {
  const wc = win?.webContents
  if (!wc) return
  const level = step === null ? 0 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, wc.getZoomLevel() + step))
  wc.setZoomLevel(level)
  writeJson(ZOOM_FILE, { ...readJson<Record<string, unknown>>(ZOOM_FILE, {}), zoom: level })
  toWindow('zoom', wc.getZoomFactor())
}

function createWindow() {
  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 820,
    minHeight: 520,
    // Tests drive a window nobody needs to see (and that must not take the user's focus).
    show: !process.env.YAGURA_HIDDEN,
    backgroundColor: themeById(readJson<{ theme?: string }>('config.json', {}).theme).colors.ink,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      webviewTag: true,
    },
  })
  win.on('closed', () => (win = null))
  // Every load (a reload too) comes back at the kept size.
  win.webContents.on('did-finish-load', () => win?.webContents.setZoomLevel(savedZoom()))
  // Full screen has no traffic lights: the page stops keeping room for them.
  win.on('enter-full-screen', () => toWindow('fullscreen', true))
  win.on('leave-full-screen', () => toWindow('fullscreen', false))
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** Menu items act on the window's panes; the page decides what each one means. */
function buildMenu() {
  const act = (label: string, accelerator: string | undefined, action: string, arg?: unknown): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => toWindow('menu', action, arg),
  })
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'yagura',
      submenu: [{ role: 'about' }, { type: 'separator' }, act('Settings…', 'Cmd+,', 'settings'), { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }],
    },
    {
      label: 'File',
      submenu: [
        act('New tab…', 'Cmd+T', 'new-tab'),
        act('New agent tab', 'Cmd+Shift+A', 'new', 'agent'),
        act('New terminal tab', 'Cmd+Shift+T', 'new', 'term'),
        act('New space…', 'Cmd+Shift+N', 'new-space'),
        { type: 'separator' },
        act('Close pane', 'Cmd+W', 'close-pane'),
        { label: 'Close window', accelerator: 'Cmd+Shift+W', role: 'close' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    {
      label: 'Pane',
      submenu: [
        act('Split right…', 'Cmd+D', 'split', 'row'),
        act('Split down…', 'Cmd+Shift+D', 'split', 'col'),
        act('Maximize / restore', 'Cmd+Shift+Enter', 'zoom'),
        { type: 'separator' },
        act('Go to agent needing attention', 'Cmd+J', 'attention'),
        act('Go to pane…', 'Cmd+K', 'switcher'),
        { type: 'separator' },
        act('Show preview on the right', 'Cmd+Shift+P', 'preview'),
        act('Show changes on the right', 'Cmd+Shift+G', 'diff'),
        act('Select an area for the agent', 'Cmd+Shift+S', 'select'),
        act('Switch preview screen size', 'Cmd+Shift+M', 'viewport'),
        { type: 'separator' },
        act('Focus left pane', 'Cmd+Alt+Left', 'focus', 'left'),
        act('Focus right pane', 'Cmd+Alt+Right', 'focus', 'right'),
        act('Focus pane above', 'Cmd+Alt+Up', 'focus', 'up'),
        act('Focus pane below', 'Cmd+Alt+Down', 'focus', 'down'),
        { type: 'separator' },
        act('Move pane left', 'Cmd+Alt+Shift+Left', 'move', 'left'),
        act('Move pane right', 'Cmd+Alt+Shift+Right', 'move', 'right'),
        act('Move pane up', 'Cmd+Alt+Shift+Up', 'move', 'up'),
        act('Move pane down', 'Cmd+Alt+Shift+Down', 'move', 'down'),
        { type: 'separator' },
        act('Widen pane left', 'Cmd+Ctrl+Left', 'resize', 'left'),
        act('Widen pane right', 'Cmd+Ctrl+Right', 'resize', 'right'),
        act('Grow pane up', 'Cmd+Ctrl+Up', 'resize', 'up'),
        act('Grow pane down', 'Cmd+Ctrl+Down', 'resize', 'down'),
        act('Even out panes', 'Cmd+Ctrl+=', 'equalize'),
      ],
    },
    {
      label: 'Preview',
      submenu: [
        act('Reload page', 'Cmd+R', 'reload-preview'),
        act('Back', 'Cmd+[', 'web-nav', 'back'),
        act('Forward', 'Cmd+]', 'web-nav', 'forward'),
        act('Go to address', 'Cmd+L', 'web-nav', 'address'),
      ],
    },
    {
      label: 'Tab',
      submenu: [
        act('Next tab', 'Cmd+Shift+]', 'tab-step', 1),
        act('Previous tab', 'Cmd+Shift+[', 'tab-step', -1),
        { type: 'separator' },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => act(`Tab ${n}`, `Cmd+${n}`, 'tab', n - 1)),
        act('Last tab', 'Cmd+9', 'tab', 8),
        { type: 'separator' },
        act('Move tab left', 'Cmd+Ctrl+Shift+[', 'tab-move', -1),
        act('Move tab right', 'Cmd+Ctrl+Shift+]', 'tab-move', 1),
      ],
    },
    {
      label: 'Space',
      submenu: [
        act('Next space', 'Cmd+Ctrl+]', 'space-step', 1),
        act('Previous space', 'Cmd+Ctrl+[', 'space-step', -1),
        { type: 'separator' },
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => act(`Space ${n}`, `Cmd+Ctrl+${n}`, 'space', n - 1)),
      ],
    },
    { label: 'View', submenu: [act('Toggle sidebar', 'Cmd+B', 'sidebar'), { type: 'separator' },
      { id: 'zoom-in', label: 'Larger text', accelerator: 'CmdOrCtrl+Plus', click: () => zoomBy(ZOOM_STEP) },
      // ⌘= on a US keyboard and ⌘; on a JIS one are where "+" is, unshifted.
      { label: 'Larger text', accelerator: 'CmdOrCtrl+=', click: () => zoomBy(ZOOM_STEP), visible: false, acceleratorWorksWhenHidden: true },
      { label: 'Larger text', accelerator: 'CmdOrCtrl+;', click: () => zoomBy(ZOOM_STEP), visible: false, acceleratorWorksWhenHidden: true },
      { id: 'zoom-out', label: 'Smaller text', accelerator: 'CmdOrCtrl+-', click: () => zoomBy(-ZOOM_STEP) },
      { id: 'zoom-reset', label: 'Reset text size', accelerator: 'CmdOrCtrl+0', click: () => zoomBy(null) },
      { type: 'separator' },
      act('Keyboard shortcuts', 'Cmd+/', 'help'),
      // ⌘R is the preview's; reloading yagura itself is for development.
      { label: 'Reload yagura', accelerator: 'Cmd+Alt+Shift+R', role: 'reload' },
      { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Pages are shown an ordinary Chrome: some (sign-in pages above all) turn away a browser that names itself an app.
app.userAgentFallback = app.userAgentFallback.replace(/\s(?:yagura-app|Electron)\/\S+/g, '')

app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() !== 'webview') return
  wc.setWindowOpenHandler(({ url, features }) => {
    // A window asked for with a size is a sign-in or a share dialog, and gets to open;
    // a link that only wants a new tab is followed in the pane itself.
    if (features) return { action: 'allow' }
    if (/^(https?|file):/.test(url)) void wc.loadURL(url)
    return { action: 'deny' }
  })
})

app.whenReady().then(() => {
  protocol.handle('yagura-file', (req) => net.fetch(pathToFileURL(decodeURIComponent(new URL(req.url).pathname)).toString()))
  // A test's instance (npm run check, its window hidden) stays out of the Dock too: they run several at a time,
  // and a row of yagura icons would come and go there on every check.
  if (process.env.YAGURA_HIDDEN) app.dock?.hide()
  // Run from the repository, this is node_modules' Electron.app, whose own icon the Dock would show (the built yagura.app has ours).
  else if (!app.isPackaged) app.dock?.setIcon(join(__dirname, '../../resources/icon.png'))
  startBridge()
  buildMenu()
  createWindow()
  // On macOS the app outlives its window: agents and shells keep running until it quits.
  app.on('activate', () => {
    if (!win) createWindow()
  })
})

app.on('second-instance', (_e, _argv, _dir, data) => {
  if (!win) createWindow()
  else {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  const cwd = (data as { cwd?: string | null } | undefined)?.cwd
  if (cwd) {
    // A window just created is not listening yet.
    if (win?.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(() => toWindow('open-space', cwd), 600))
    else toWindow('open-space', cwd)
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// ── what each repository's own tools say about the folders in use (status.ts), for the status bar and the sidebar ──
const statusWatch = watchStatus((all) => toWindow('status', all))
ipcMain.handle('status:watch', (_e, cwds: string[]) => {
  statusWatch.watch(Array.isArray(cwds) ? cwds : [])
  return statusWatch.now()
})

app.on('before-quit', () => {
  for (const t of terms.values()) t.proc.kill()
  for (const c of shellRuns.values()) {
    try {
      if (c.pid) process.kill(-c.pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  bridge?.stdin.end()
})
