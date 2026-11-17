// The window's state: spaces, tabs, the split layout of each tab, and the panes in it.
import { reactive, toRaw, watch } from 'vue'
import { applyEvent, requestCount, fileUrl, isBusy, newAgent, PERMISSION_MODES, toolLabel, toolSummary } from './agent'
import { cssVars, themeById } from '../../shared/themes'
import { playDone } from './sound'
import type { Agent, Attachment, ModelInfo, SlashCommand } from './agent'
import type { WebPage } from './pages'
import { fontStacks } from './fonts'

export type PaneType = 'agent' | 'term' | 'web' | 'diff'
export type Dir = 'row' | 'col'
export type Layout = { pane: string } | { dir: Dir; ratio: number; a: Layout; b: Layout }

export interface Tab {
  id: string
  /** The name the user gave it; without one it goes by its focused pane. */
  name?: string
  layout: Layout
  focus: string
  zoom: boolean
}

export interface Space {
  id: string
  name: string
  cwd: string
  branch: string | null
  tabs: Tab[]
  active: number
}

export interface Pane {
  id: string
  type: PaneType
  cwd: string
  title: string
  /** web: the address shown; term: the dev server its output announced. */
  url?: string
  localUrl?: string | null
  /** web: bumped to make the page reload. */
  reloadTick?: number
  /** web: bumped to start picking an area. */
  selectTick?: number
  /** web: bumped to make the page go to `url`. */
  goTick?: number
  /** web: a request from a key: back, forward, or to the address field (`at` tells requests apart). */
  nav?: { what: 'back' | 'forward' | 'address'; at: number }
  /** web: the screen the page is laid out for; null or absent: the pane itself. */
  viewport?: Viewport | null
  /** web: the pages open, as tabs (`url` and `title` are the shown one's; see pages.ts). */
  pages?: WebPage[]
  /** web: which of `pages` is shown. */
  page?: number
  /** diff: which changes are shown, how, and the comments written on them so far. */
  scope?: DiffScope
  split?: boolean | null
  comments?: ReviewComment[]
}

export interface Viewport {
  width: number
  /** null: as tall as the pane allows (a desktop window); a number: a device of that height. */
  height: number | null
  mobile: boolean
}

/** The screens a web pane can lay its page out for, whatever its own size. */
export const SCREENS: { name: string; view: Viewport | null }[] = [
  { name: 'Fit pane', view: null },
  { name: 'Phone', view: { width: 390, height: 844, mobile: true } },
  { name: 'Tablet', view: { width: 768, height: 1024, mobile: true } },
  { name: 'PC', view: { width: 1280, height: null, mobile: false } },
  { name: 'PC wide', view: { width: 1440, height: null, mobile: false } },
  { name: 'Full HD', view: { width: 1920, height: null, mobile: false } },
]

/** The screen of a given width: one of the usual ones, else a window that wide. */
export const screenOf = (width: number): Viewport => SCREENS.find((x) => x.view?.width === width)?.view ?? { width, height: null, mobile: false }

/** Not committed yet / the last commit / what agents edited in this space. */
export type DiffScope = 'work' | 'last' | 'agent'

export interface ReviewComment {
  id: number
  file: string
  /** The line it is about: on the new side, or on the old one for a removed line. */
  side: 'old' | 'new'
  line: number
  code: string
  text: string
}

/** The latest word from Claude on a usage limit: close to it, or over it, and when it resets. */
export interface RateLimit {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** five_hour, seven_day, seven_day_opus, ... */
  kind: string | null
  /** When the window resets (ms), if known. */
  resetsAt: number | null
}

export interface UsageItem {
  label: string
  pct: number
  resets: string | null
}

export type Place = 'tab' | Dir

export type Overlay =
  | null
  | { type: 'chooser'; place: Place }
  | { type: 'settings' }
  | { type: 'space' }
  | { type: 'help' }
  | { type: 'switcher' }
  | { type: 'image'; src: string; label: string }
  | { type: 'confirm'; title: string; detail: string; yes: string; run: () => void }

export interface Config {
  new_tab: string
  /** false: no notification outside the window when an agent finishes or waits. */
  notify?: boolean
  show_cost?: boolean
  /** false: no sound when an agent finishes. */
  sound?: boolean
  /** Which sound: one of the app's tones (sound.ts) or `mac:<name>`. Missing: the default tone. */
  chime?: string
  /** A theme's id (src/shared/themes.ts); missing or unknown: the default. */
  theme?: string
  /** Font families for the interface and for code and terminals (fonts.ts); missing: yagura's own. */
  font_ui?: string
  font_mono?: string
  agent: { kind: string; model: string; mode: string }
  [k: string]: unknown
}

export const state = reactive({
  spaces: [] as Space[],
  /** The space (its id) whose name is being edited in the sidebar. */
  renamingSpace: null as string | null,
  /** The tab (its id) whose name is being edited in the tab bar. */
  renamingTab: null as string | null,
  active: 0,
  panes: {} as Record<string, Pane>,
  agents: {} as Record<string, Agent>,
  usage: [] as UsageItem[],
  /** When the usage figures were last read (ms). */
  usageAt: null as number | null,
  rateLimit: null as RateLimit | null,
  models: [] as ModelInfo[],
  commands: [] as SlashCommand[],
  config: { new_tab: 'agent', agent: { kind: 'claude', model: 'default', mode: 'default' } } as Config,
  overlay: null as Overlay,
  flash: null as { text: string; error: boolean; at: number } | null,
  home: '',
  now: Date.now(),
  seq: 1,
  showCost: false,
  /** Bumped when an agent's tool finishes, so views of the files look again. */
  fileTick: 0,
  /** Whether the window is the one being typed into (false while another app is in front). */
  windowFocused: true,
  /** The sidebar folded down to a rail of marks. */
  sidebarFolded: false,
  /** The window fills the screen, so it has no traffic lights to keep clear of. */
  fullscreen: false,
})

const api = window.yagura

export const space = () => state.spaces[state.active] as Space | undefined
export const tab = () => {
  const s = space()
  return s?.tabs[s.active]
}
export const focusedPane = () => {
  const t = tab()
  return t ? state.panes[t.focus] : undefined
}
export const tilde = (p: string) => (state.home && p.startsWith(state.home) ? '~' + p.slice(state.home.length) : p)
export const untilde = (p: string) => (p.startsWith('~') ? state.home + p.slice(1) : p)

export function flash(text: string, error = false) {
  // A passing note ("Copied") does not push an error off the screen while it is still up.
  if (!error && state.flash?.error && Date.now() - state.flash.at < 12000) return
  state.flash = { text, error, at: Date.now() }
}

// ── layout ──────────────────────────────────────────────────

export const leaves = (l: Layout): string[] => ('pane' in l ? [l.pane] : [...leaves(l.a), ...leaves(l.b)])

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Where each pane and each divider sits, as fractions of the tab's area. */
export function arrange(l: Layout, r: Rect = { x: 0, y: 0, w: 1, h: 1 }, panes: (Rect & { id: string })[] = [], dividers: (Rect & { node: Layout & { dir: Dir }; area: Rect })[] = []) {
  if ('pane' in l) {
    panes.push({ id: l.pane, ...r })
  } else {
    const [ra, rb] =
      l.dir === 'row'
        ? [{ ...r, w: r.w * l.ratio }, { ...r, x: r.x + r.w * l.ratio, w: r.w * (1 - l.ratio) }]
        : [{ ...r, h: r.h * l.ratio }, { ...r, y: r.y + r.h * l.ratio, h: r.h * (1 - l.ratio) }]
    arrange(l.a, ra, panes, dividers)
    arrange(l.b, rb, panes, dividers)
    dividers.push({ node: l, area: r, ...(l.dir === 'row' ? { x: rb.x, y: r.y, w: 0, h: r.h } : { x: r.x, y: rb.y, w: r.w, h: 0 }) })
  }
  return { panes, dividers }
}

function splitAt(l: Layout, target: string, added: string, dir: Dir): Layout {
  if ('pane' in l) return l.pane === target ? { dir, ratio: 0.5, a: l, b: { pane: added } } : l
  return { ...l, a: splitAt(l.a, target, added, dir), b: splitAt(l.b, target, added, dir) }
}

function without(l: Layout, target: string): Layout | null {
  if ('pane' in l) return l.pane === target ? null : l
  const a = without(l.a, target)
  const b = without(l.b, target)
  return a && b ? { ...l, a, b } : (a ?? b)
}

const locate = (id: string) => {
  for (const [si, s] of state.spaces.entries()) {
    const ti = s.tabs.findIndex((t) => leaves(t.layout).includes(id))
    if (ti >= 0) return { si, ti, space: s, tab: s.tabs[ti] }
  }
  return null
}

// ── panes ───────────────────────────────────────────────────

const newId = () => `p${state.seq++}`

function createPane(type: PaneType, cwd: string, url?: string): Pane {
  const id = newId()
  const pane: Pane = { id, type, cwd, title: type === 'agent' ? 'Agent' : type === 'term' ? 'shell' : type === 'diff' ? 'Changes' : 'Preview' }
  if (type === 'web') {
    pane.url = url ?? ''
    pane.reloadTick = 0
    pane.selectTick = 0
  }
  if (type === 'diff') {
    pane.scope = 'work'
    pane.split = null
    pane.comments = []
  }
  if (type === 'agent') startAgent(id, cwd)
  state.panes[id] = pane
  return pane
}

function startAgent(id: string, cwd: string) {
  const d = state.config.agent
  const agent = newAgent(id, cwd, d.model, d.mode)
  agent.models = state.models
  agent.commands = state.commands
  state.agents[id] = agent
  // The session opens right away, so Claude is up before the first message.
  void api.agent({ cmd: 'spawn', id, cwd, mode: agent.permMode, model: agent.modelChoice, preview: true, browser: true })
}

/** Starts the session of a conversation shown from before the quit; what is sent next continues it. */
function wake(agent: Agent) {
  agent.dormant = false
  agent.resuming = !!agent.sessionId
  agent.phase = 'starting'
  if (!agent.sessionId) agent.entries.push({ kind: 'notice', text: "Can't pick up the previous conversation, so this continues as a new one", error: false })
  void api.agent({ cmd: 'spawn', id: agent.id, cwd: agent.cwd, mode: agent.permMode, model: agent.modelChoice, preview: true, browser: true, keep: true, resume: agent.sessionId ?? undefined })
}

/** Opens a pane as a new tab, or beside the focused one. */
/** The smallest a pane is made by splitting, in pixels. */
const MIN_PANE = { w: 240, h: 140 }

export function place(type: PaneType, where: Place, url?: string): Pane | undefined {
  const s = space()
  if (!s) return
  const pane = createPane(type, s.cwd, url)
  const t = tab()
  // Halving a pane already narrow (or short) would leave two slivers: the new one opens as a tab.
  const box = document.querySelector('.pane.focus')?.getBoundingClientRect()
  const cramped = !!box && (where === 'row' ? box.width < 2 * MIN_PANE.w : where === 'col' && box.height < 2 * MIN_PANE.h)
  if (cramped) flash('No room to split this pane: opened in a new tab')
  if (where !== 'tab' && t && !cramped) {
    t.layout = splitAt(t.layout, t.focus, pane.id, where)
    t.focus = pane.id
    t.zoom = false
  } else {
    s.tabs.push({ id: newId(), layout: { pane: pane.id }, focus: pane.id, zoom: false })
    s.active = s.tabs.length - 1
  }
  return pane
}

/** Ends what runs in a pane and forgets it; where it sat in a layout is the caller's to tidy. */
function disposePane(id: string) {
  const pane = state.panes[id]
  if (!pane) return
  if (pane.type === 'agent') {
    void api.agent({ cmd: 'close', id })
    delete state.agents[id]
  }
  if (pane.type === 'term') api.ptyKill(id)
  delete state.panes[id]
}

export function closePane(id: string) {
  if (!state.panes[id]) return
  const at = locate(id)
  disposePane(id)
  if (!at) return
  const rest = without(at.tab.layout, id)
  if (rest) {
    at.tab.layout = rest
    if (at.tab.focus === id) at.tab.focus = leaves(rest)[0]
    at.tab.zoom = false
  } else {
    at.space.tabs.splice(at.ti, 1)
    at.space.active = Math.min(at.space.active, Math.max(0, at.space.tabs.length - 1))
  }
}

const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'weekly Opus limit',
  seven_day_sonnet: 'weekly Sonnet limit',
  overage: 'extra usage limit',
}

/** A usage limit in a line: "Close to the 5-hour limit · resets 6:30 PM". */
export function limitText(r: RateLimit): string {
  const name = LIMIT_NAMES[r.kind ?? ''] ?? 'usage limit'
  const head = r.status === 'rejected' ? `${name[0].toUpperCase()}${name.slice(1)} reached` : `Close to the ${name}`
  if (!r.resetsAt) return head
  const d = new Date(r.resetsAt)
  const sameDay = d.toDateString() === new Date().toDateString()
  const when = d.toLocaleString('en-US', sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  return `${head} · resets ${when}`
}

/** What closing these panes would end, in sentences; empty when nothing would be lost. */
async function wouldEnd(ids: string[]): Promise<string[]> {
  const talks = ids.filter((id) => state.panes[id]?.type === 'agent' && state.agents[id]?.asked).length
  // (Missing until the app restarts after an update that added it: then nothing is reported.)
  const running: string[] = (await api.ptyBusy?.(ids.filter((id) => state.panes[id]?.type === 'term'))) ?? []
  const names = [...new Set(running)]
  return [
    talks ? (talks === 1 ? 'The conversation with Claude will be lost' : `${talks} conversations with Claude will be lost`) : '',
    names.length ? `${names.join(', ')} ${names.length === 1 && running.length === 1 ? 'is' : 'are'} still running and will be stopped` : '',
  ].filter(Boolean)
}

/** Closes the focused pane, asking first when that would end something (a conversation, a running program). */
export async function requestClose(id?: string) {
  const pane = id ? state.panes[id] : focusedPane()
  if (!pane) return
  const lost = await wouldEnd([pane.id])
  if (lost.length) state.overlay = { type: 'confirm', title: 'Close this pane?', detail: lost.join('. '), yes: 'Close', run: () => closePane(pane.id) }
  else closePane(pane.id)
}

/** Closes a tab and all its panes, asking first the same way. */
export async function requestCloseTab(t: Tab) {
  const ids = leaves(t.layout)
  const lost = await wouldEnd(ids)
  const run = () => ids.forEach(closePane)
  if (lost.length) state.overlay = { type: 'confirm', title: 'Close this tab?', detail: lost.join('. '), yes: 'Close', run }
  else run()
}

/** Whether the focused pane may take the keyboard now: not over a dialog, and not from a field
    being typed in outside the panes (a tab or space being renamed). */
export function mayTakeFocus(): boolean {
  const el = document.activeElement
  if (state.overlay || state.renamingTab || state.renamingSpace) return false
  return !(el?.matches('input, textarea, [contenteditable]') && !el.closest('[data-pane]'))
}

export function focusPane(id: string) {
  const at = locate(id)
  if (!at) return
  state.active = at.si
  at.space.active = at.ti
  at.tab.focus = id
}

export type Side = 'left' | 'right' | 'up' | 'down'

export function focusToward(dir: Side) {
  const t = tab()
  const next = t && neighbor(t.layout, t.focus, dir)
  if (next) t.focus = next
}

/** The pane next to one, on a side: the nearest, and of those the one sharing the longest edge. */
function neighbor(layout: Layout, id: string, dir: Side): string | null {
  const { panes } = arrange(layout)
  const from = panes.find((p) => p.id === id)
  if (!from) return null
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0)
  const eps = 1e-6
  let best: { gap: number; shared: number; id: string } | null = null
  for (const p of panes) {
    if (p.id === from.id) continue
    let gap: number, shared: number
    if (dir === 'left' && p.x + p.w <= from.x + eps) [gap, shared] = [from.x - (p.x + p.w), overlap(from.y, from.y + from.h, p.y, p.y + p.h)]
    else if (dir === 'right' && p.x >= from.x + from.w - eps) [gap, shared] = [p.x - (from.x + from.w), overlap(from.y, from.y + from.h, p.y, p.y + p.h)]
    else if (dir === 'up' && p.y + p.h <= from.y + eps) [gap, shared] = [from.y - (p.y + p.h), overlap(from.x, from.x + from.w, p.x, p.x + p.w)]
    else if (dir === 'down' && p.y >= from.y + from.h - eps) [gap, shared] = [p.y - (from.y + from.h), overlap(from.x, from.x + from.w, p.x, p.x + p.w)]
    else continue
    if (shared <= eps) continue
    if (!best || gap < best.gap - eps || (Math.abs(gap - best.gap) < eps && shared > best.shared)) best = { gap, shared, id: p.id }
  }
  return best?.id ?? null
}

// ── rearranging panes ───────────────────────────────────────

/** A layout with one pane put on a side of another. */
function besideOf(l: Layout, target: string, added: string, side: Side): Layout {
  if ('pane' in l) {
    if (l.pane !== target) return l
    const dir: Dir = side === 'left' || side === 'right' ? 'row' : 'col'
    const first = side === 'left' || side === 'up'
    return { dir, ratio: 0.5, a: first ? { pane: added } : l, b: first ? l : { pane: added } }
  }
  return { ...l, a: besideOf(l.a, target, added, side), b: besideOf(l.b, target, added, side) }
}

/** A layout with two panes' places exchanged. */
function swapped(l: Layout, x: string, y: string): Layout {
  if ('pane' in l) return l.pane === x ? { pane: y } : l.pane === y ? { pane: x } : l
  return { ...l, a: swapped(l.a, x, y), b: swapped(l.b, x, y) }
}

/**
 * Moves a pane within its tab: onto a side of another pane (splitting that one's place),
 * or into its place, the two changing places ('swap').
 */
export function movePane(id: string, target: string, side: Side | 'swap') {
  const at = locate(id)
  if (!at || id === target || !leaves(at.tab.layout).includes(target)) return
  if (side === 'swap') at.tab.layout = swapped(at.tab.layout, id, target)
  else {
    const rest = without(at.tab.layout, id)
    if (!rest) return
    at.tab.layout = besideOf(rest, target, id, side)
  }
  at.tab.focus = id
  at.tab.zoom = false
}

/**
 * Moves the focused pane one step toward a side: it changes places with the pane there,
 * and with none there it goes to that edge of the tab, across its whole width or height.
 */
export function moveToward(dir: Side) {
  const t = tab()
  if (!t || leaves(t.layout).length < 2) return
  const id = t.focus
  const next = neighbor(t.layout, id, dir)
  if (next) return movePane(id, next, 'swap')
  const rest = without(t.layout, id)
  if (!rest) return
  const row = dir === 'left' || dir === 'right'
  const first = dir === 'left' || dir === 'up'
  // Already spanning that edge on its own: nothing to do.
  if ('dir' in t.layout && t.layout.dir === (row ? 'row' : 'col') && 'pane' in (first ? t.layout.a : t.layout.b) && (first ? t.layout.a : t.layout.b).pane === id) return
  t.layout = { dir: row ? 'row' : 'col', ratio: 0.5, a: first ? { pane: id } : rest, b: first ? rest : { pane: id } }
  t.zoom = false
}

/** Takes a pane out of its tab into a tab of its own, after it. */
export function paneToNewTab(id: string) {
  const at = locate(id)
  if (!at) return
  const rest = without(at.tab.layout, id)
  if (!rest) return flash('This is the only pane in this tab')
  at.tab.layout = rest
  if (at.tab.focus === id) at.tab.focus = leaves(rest)[0]
  at.tab.zoom = false
  at.space.tabs.splice(at.ti + 1, 0, { id: newId(), layout: { pane: id }, focus: id, zoom: false })
  at.space.active = at.ti + 1
}

/** What a pane of a kind is called. */
export const KIND_NAMES: Record<PaneType, string> = { agent: 'Agent', term: 'Terminal', web: 'Preview', diff: 'Changes' }

/**
 * Shows something else in a pane's place: a new pane of another kind takes it, and the old
 * one ends. A page shown there opens on the tab's preview, as ⇧⌘P would.
 */
export function replacePane(id: string, type: PaneType) {
  const old = state.panes[id]
  const at = locate(id)
  if (!old || !at || old.type === type) return
  let url: string | undefined
  if (type === 'web') {
    const near = [id, ...leaves(at.tab.layout), ...at.space.tabs.flatMap((x) => leaves(x.layout))]
    url = near.map((x) => previewOf(state.panes[x])).find(Boolean)?.url ?? ''
  }
  const pane = createPane(type, old.cwd, url)
  at.tab.layout = swapped(at.tab.layout, id, pane.id)
  if (at.tab.focus === id) at.tab.focus = pane.id
  disposePane(id)
}

/** Switches a pane's kind, asking first when that would end a conversation or a shell. */
export function requestReplace(id: string, type: PaneType) {
  const old = state.panes[id]
  if (!old || old.type === type) return
  const talked = old.type === 'agent' && state.agents[id]?.asked
  if (!talked && old.type !== 'term') return replacePane(id, type)
  state.overlay = {
    type: 'confirm',
    title: `Switch this pane to ${KIND_NAMES[type]}?`,
    detail: talked ? 'The conversation with Claude will be lost' : 'The shell will exit',
    yes: 'Switch',
    run: () => replacePane(id, type),
  }
}

// ── what needs the user ─────────────────────────────────────

/** Whether an agent is held up until the user looks: waiting for approval, or finished unseen. */
export const wantsUser = (a: Agent | undefined) => !!a && (a.phase === 'waiting' || a.unread)

const everyPane = () => state.spaces.flatMap((s) => s.tabs.flatMap((t) => leaves(t.layout)))

/** Goes to the next agent that needs the user, those waiting for approval first. */
export function nextAttention() {
  const ids = everyPane()
  const from = ids.indexOf(tab()?.focus ?? '')
  const after = [...ids.slice(from + 1), ...ids.slice(0, from + 1)]
  const next = after.find((id) => state.agents[id]?.phase === 'waiting' && id !== tab()?.focus) ?? after.find((id) => state.agents[id]?.unread)
  if (!next) return flash('No agent needs attention')
  focusPane(next)
}

// ── spaces ──────────────────────────────────────────────────

export async function createSpace(name: string | null, cwd: string, branch: string | null, first: PaneType | null) {
  const s: Space = {
    id: newId(),
    name: name || cwd.split('/').filter(Boolean).pop() || 'space',
    cwd,
    branch: branch ?? (await api.gitBranch(cwd)) ?? null,
    tabs: [],
    active: 0,
  }
  state.spaces.push(s)
  state.active = state.spaces.length - 1
  if (first) place(first, 'tab')
  else state.overlay = { type: 'chooser', place: 'tab' }
}

/** Goes to the space of a folder, making one when there is none. */
export async function openSpaceFor(cwd: string) {
  const at = state.spaces.findIndex((s) => s.cwd === cwd)
  if (at >= 0) state.active = at
  else await createSpace(null, cwd, null, null)
}

/** Removes a space and ends what runs in it. The last one stays: the window always shows a space. */
export function closeSpace(index: number) {
  const s = state.spaces[index]
  if (!s || state.spaces.length < 2) return
  for (const id of s.tabs.flatMap((t) => leaves(t.layout))) closePane(id)
  state.spaces.splice(index, 1)
  // The space being looked at stays the one looked at, unless it is the one removed.
  if (index < state.active) state.active--
  state.active = Math.min(state.active, state.spaces.length - 1)
  if (state.renamingSpace === s.id) state.renamingSpace = null
}

/** Removes a space, asking first when that would end something. */
export function requestCloseSpace(index: number) {
  const s = state.spaces[index]
  if (!s) return
  if (state.spaces.length < 2) return flash("Can't delete the last space", true)
  const panes = s.tabs.flatMap((t) => leaves(t.layout))
  if (!panes.length) return closeSpace(index)
  const talks = panes.filter((id) => state.agents[id]?.asked).length
  const terms = panes.filter((id) => state.panes[id]?.type === 'term').length
  const detail = [
    `${s.tabs.length} tab${s.tabs.length === 1 ? '' : 's'} will be closed`,
    talks ? `${talks} conversation${talks === 1 ? '' : 's'} with Claude will be lost` : '',
    terms ? `${terms} shell${terms === 1 ? '' : 's'} will exit` : '',
    // Only the space goes: what is on disk is the user's to remove.
    s.branch?.startsWith('yagura/') ? `The worktree folder and branch ${s.branch} are kept` : 'The folder and its files are kept',
  ].filter(Boolean).join('. ')
  // By id: the list may have changed by the time the answer comes.
  const run = () => closeSpace(state.spaces.findIndex((x) => x.id === s.id))
  state.overlay = { type: 'confirm', title: `Delete space "${s.name}"?`, detail, yes: 'Delete', run }
}

/** Opens a space's name for editing in the sidebar. */
export function startRenameSpace(index: number) {
  const s = state.spaces[index]
  if (!s) return
  state.sidebarFolded = false
  state.renamingSpace = s.id
}

/** Opens a tab's name for editing in the tab bar: the one given, else the one in view. */
export function startRenameTab(id?: string) {
  const target = id ?? tab()?.id
  if (target) state.renamingTab = target
}

/** Names a tab; an empty name hands the naming back to its focused pane. */
export function renameTab(id: string, name: string) {
  const t = state.spaces.flatMap((s) => s.tabs).find((x) => x.id === id)
  if (!t) return
  const next = name.trim()
  if (next) t.name = next
  else delete t.name
}

export function renameSpace(id: string, name: string) {
  const s = state.spaces.find((x) => x.id === id)
  const next = name.trim()
  if (s && next) s.name = next
}

// ── agents ──────────────────────────────────────────────────

export function sendMessage(agent: Agent) {
  const typed = agent.input.trim()
  if (!typed && !agent.attachments.length) return
  if (agent.phase === 'closed' || agent.phase === 'error') return flash('This agent has exited. Open a new tab to continue', true)
  if (agent.dormant) wake(agent)
  const reviews = agent.attachments.filter((a) => a.kind === 'review').map((a) => a.note ?? '')
  const pictures = agent.attachments.filter((a) => a.kind !== 'review')
  const notes = pictures.filter((a) => a.note).map((a, i) => `Selection ${i + 1}: ${a.note}`)
  // Commands run with `!` since the last message go along, as Claude Code does, so Claude knows what was seen.
  const text = [...agent.shellNotes, typed, ...reviews, ...notes].filter(Boolean).join('\n\n')
  const images = pictures.map((a) => a.path)
  agent.input = ''
  agent.attachments = []
  void api.agent({ cmd: 'send', id: agent.id, text, shown: typed, notes, reviews, images })
  // The sidebar names the work: at once from the request (a picture with it often says more
  // than its words), and again once the agent's first reply says what it will do.
  agent.naming = null
  if (typed && !typed.startsWith('/')) {
    const last = [...agent.entries].reverse().find((e) => e.kind === 'assistant' && !e.sub)
    const context = last?.kind === 'assistant' ? last.text.slice(-800) : undefined
    // The request this is will be the next one in the conversation; its summary answers to that number.
    const naming = { text: typed.slice(0, 1500), images: images.slice(0, 3), context, turn: requestCount(agent) + 1 }
    agent.naming = naming
    // Sent as the plain object: read back through the agent, `images` is a reactive proxy, which IPC cannot clone.
    void api.agent({ cmd: 'summarize', id: agent.id, ...naming })
  }
}

/** The first reply of a turn that says something (not just "ok"): the agent's own words for the work. */
function renameFromReply(agent: Agent, text: string) {
  const n = toRaw(agent.naming)
  if (!n || text.trim().length < 20) return
  agent.naming = null
  void api.agent({ cmd: 'summarize', id: agent.id, ...n, plan: text.slice(0, 1200) })
}

/** Runs `!command` from an agent's input in its folder; nothing goes to Claude until the next message. */
export function runShell(agent: Agent, command: string) {
  if (!command.trim()) return
  agent.input = ''
  void api.shellRun(agent.id, command.trim(), agent.cwd)
}

/** Stops the agent's command that is still running, if there is one; says whether there was. */
export function stopShell(agent: Agent): boolean {
  const run = [...agent.entries].reverse().find((e) => e.kind === 'shell' && e.running)
  if (run?.kind !== 'shell') return false
  api.shellStop(run.runId)
  return true
}

export function answer(agent: Agent, allow: boolean, always = false, message?: string) {
  const p = agent.pending[0]
  if (!p) return
  void api.agent({ cmd: 'permission', id: agent.id, reqId: p.reqId, allow, always, message })
}

export function interrupt(agent: Agent) {
  if (!isBusy(agent) && agent.phase !== 'waiting') return
  agent.stopping = true
  void api.agent({ cmd: 'interrupt', id: agent.id })
}

export function setMode(agent: Agent, mode?: string) {
  const next = mode ?? PERMISSION_MODES[(PERMISSION_MODES.indexOf(agent.permMode) + 1) % PERMISSION_MODES.length]
  agent.permMode = next
  // Before its session is started again, a choice is only remembered; starting applies it.
  if (!agent.dormant) void api.agent({ cmd: 'mode', id: agent.id, mode: next })
}

export function setModel(agent: Agent, value: string) {
  agent.modelChoice = value === 'default' ? null : value
  agent.model = value
  agent.entries.push({ kind: 'notice', text: `Model: ${value}`, error: false })
  if (!agent.dormant) void api.agent({ cmd: 'model', id: agent.id, model: agent.modelChoice })
}

// ── preview and picked areas ────────────────────────────────

/** What a pane has to show in a web pane: a server its output announced, or what its agent made. */
export function previewOf(pane: Pane | undefined): { url: string; shown: string } | null {
  if (!pane) return null
  if (pane.type === 'term' && pane.localUrl) return { url: pane.localUrl, shown: pane.localUrl }
  const p = state.agents[pane.id]?.preview
  if (!p) return null
  if (p.kind === 'url') return { url: p.value, shown: p.value }
  return { url: fileUrl(p.value), shown: p.value.startsWith(pane.cwd + '/') ? p.value.slice(pane.cwd.length + 1) : tilde(p.value) }
}

/** Opens a web pane to the right: the focused pane's preview, else its tab's, else its space's. */
export function openPreview() {
  const s = space()
  const t = tab()
  if (!s || !t) return
  const candidates = [t.focus, ...leaves(t.layout), ...s.tabs.flatMap((x) => leaves(x.layout))]
  const found = candidates.map((id) => previewOf(state.panes[id])).find(Boolean)
  // The tab has a preview already: that one comes forward (given the page, if it has none).
  const open = leaves(t.layout).find((id) => state.panes[id]?.type === 'web')
  if (open) {
    const pane = state.panes[open]
    if (!pane.url && found?.url) {
      pane.url = found.url
      pane.goTick = (pane.goTick ?? 0) + 1
    }
    t.zoom = false
    t.focus = open
    return
  }
  place('web', 'row', found?.url ?? '')
}

/** Shows a page an agent asked for: in a web pane of its tab if there is one, else in a new one beside it. */
export function showPreview(agentId: string, url: string, width?: number | null) {
  const at = locate(agentId)
  if (!at || !url) return
  const open = leaves(at.tab.layout).find((id) => state.panes[id]?.type === 'web')
  if (open) {
    const pane = state.panes[open]
    if (width) pane.viewport = screenOf(width)
    pane.url = url
    pane.goTick = (pane.goTick ?? 0) + 1
    at.tab.zoom = false
    return
  }
  const pane = createPane('web', at.space.cwd, url)
  if (width) pane.viewport = screenOf(width)
  at.tab.layout = splitAt(at.tab.layout, agentId, pane.id, 'row')
  at.tab.zoom = false
}

/** The page of each web pane on screen, by pane: what an agent's browser tools act on. */
const webviews = new Map<string, number>()
export function registerWebview(paneId: string, wcId: number | null) {
  if (wcId === null) webviews.delete(paneId)
  else webviews.set(paneId, wcId)
}

/** Does what an agent asked in the preview of its tab (the one showPreview uses), and answers it. */
async function actInPreview(ev: { id: string; reqId: string; [k: string]: unknown }) {
  const answer = (r: { ok: boolean; text: string; image?: unknown; parts?: unknown }) => void api.agent({ cmd: 'browser_result', id: ev.id, reqId: ev.reqId, ...r })
  const at = locate(ev.id)
  const web = at && leaves(at.tab.layout).find((id) => state.panes[id]?.type === 'web')
  // A preview the agent has just opened takes a moment before its page can be reached.
  for (let i = 0; web && !webviews.has(web) && state.panes[web] && i < 50; i++) await new Promise((r) => setTimeout(r, 100))
  const wcId = web ? webviews.get(web) : undefined
  if (!web || wcId === undefined) return answer({ ok: false, text: 'No preview is open beside this conversation. Show a page with the preview tool first' })
  if (!state.panes[web].url) return answer({ ok: false, text: 'The preview has no page yet. Show one with the preview tool first' })
  const { ev: _ev, id: _id, reqId: _reqId, ...request } = ev
  answer(await api.actWeb(wcId, request))
}

/** Moves a web pane on to the next of the usual screens. */
export function nextScreen(pane: Pane) {
  const at = SCREENS.findIndex((x) => (x.view?.width ?? 0) === (pane.viewport?.width ?? 0))
  pane.viewport = SCREENS[(at + 1) % SCREENS.length].view
}

/** The agent that takes what a pane hands over: one in its tab, else in its space, else a new one below it. */
function agentBeside(paneId: string): Agent | null {
  const at = locate(paneId)
  if (!at) return null
  const usable = (id: string) => {
    const a = state.agents[id]
    return !!a && a.phase !== 'closed' && a.phase !== 'error'
  }
  let target = leaves(at.tab.layout).find(usable) ?? at.space.tabs.flatMap((t) => leaves(t.layout)).find(usable)
  if (!target) {
    const pane = createPane('agent', at.space.cwd)
    at.tab.layout = splitAt(at.tab.layout, paneId, pane.id, 'col')
    at.tab.zoom = false
    target = pane.id
  }
  return state.agents[target]
}

/** Puts a picked page area into an agent's input and goes there, so the message can be typed. */
export function attachPick(webPaneId: string, pick: Attachment) {
  const agent = agentBeside(webPaneId)
  if (!agent) return
  const n = agent.attachments.filter((a) => a.note && a.kind !== 'review').length + 1
  agent.attachments.push({ ...pick, label: `Selection ${n}` })
  focusPane(agent.id)
  flash("Selection attached to the agent's input. Write a message and send")
}

// ── changes ─────────────────────────────────────────────────

/** Shows the changes beside the focused pane, or goes to the view of them this tab already has. */
/** Shows the tab's Changes pane (opening one beside the focused pane if there is none), on a scope if given. */
export function openDiff(scope?: DiffScope) {
  const t = tab()
  const open = t && leaves(t.layout).find((id) => state.panes[id]?.type === 'diff')
  if (t && open) {
    t.zoom = false
    t.focus = open
  }
  const pane = open ? state.panes[open] : place('diff', t ? 'row' : 'tab')
  if (pane && scope) pane.scope = scope
}

/** Each file the agents of a pane's space edited, with the copy from before the first edit. */
export function baselinesNear(paneId: string): { path: string; snapshot: string | null }[] {
  const at = locate(paneId)
  const seen = new Map<string, string | null>()
  for (const id of at?.space.tabs.flatMap((t) => leaves(t.layout)) ?? []) {
    for (const [path, snapshot] of Object.entries(state.agents[id]?.baselines ?? {})) if (!seen.has(path)) seen.set(path, snapshot)
  }
  return [...seen].map(([path, snapshot]) => ({ path, snapshot })).sort((a, b) => a.path.localeCompare(b.path))
}

/** Hands the comments written on a diff to an agent's input, where a message can be added before sending. */
export function attachReview(diffPaneId: string, comments: ReviewComment[]) {
  const agent = agentBeside(diffPaneId)
  if (!agent || !comments.length) return
  const body = comments.map((c, i) => `${i + 1}. ${c.file}:${c.line}${c.side === 'old' ? ' (deleted line)' : ''}\n   > ${c.code.trim() || '(empty line)'}\n   ${c.text.split('\n').join('\n   ')}`)
  agent.attachments.push({
    path: `review:${Date.now()}`,
    label: `${comments.length} review comment${comments.length === 1 ? '' : 's'}`,
    note: `Review comments on the diff (${comments.length}):\n\n${body.join('\n\n')}`,
    kind: 'review',
  })
  focusPane(agent.id)
  flash("Review comments attached to the agent's input. Ready to send")
}

// ── start-up ────────────────────────────────────────────────

function onBridge(ev: any) {
  if (ev.ev === 'usage') {
    state.usage = ev.items
    state.usageAt = Date.now()
    return
  }
  if (ev.ev === 'error' && !ev.id) return flash(ev.message, true)
  if (ev.ev === 'rate_limit') {
    const before = state.rateLimit?.status
    const at = Number(ev.resetsAt) || null
    state.rateLimit = { status: ev.status ?? 'allowed', kind: ev.kind ?? null, resetsAt: at && at < 1e12 ? at * 1000 : at }
    if (ev.status !== before && ev.status !== 'allowed') flash(limitText(state.rateLimit), ev.status === 'rejected')
    return
  }
  if (ev.ev === 'bridge_down') {
    // Every agent at work or starting stops here, with the reason in its pane.
    for (const a of Object.values(state.agents)) {
      if (!a.dormant && ['starting', 'running', 'responding', 'waiting'].includes(a.phase)) applyEvent(a, { ev: 'error', id: a.id, message: ev.message })
    }
    return flash(ev.message, true)
  }
  if ((ev.ev === 'models' || ev.ev === 'commands') && !ev.id) {
    // Lists from the bridge's own session serve agents that have none yet.
    if (ev.ev === 'models') state.models = ev.list
    else state.commands = ev.list
    for (const a of Object.values(state.agents)) {
      if (ev.ev === 'models' && !a.models.length) a.models = ev.list
      if (ev.ev === 'commands' && !a.commands.length) a.commands = ev.list
    }
    return
  }
  const agent = state.agents[ev.id]
  if (!agent) return
  if (ev.ev === 'browser') return void actInPreview(ev)
  applyEvent(agent, ev)
  // Only as it happens: a replayed conversation must not open panes again.
  if (ev.ev === 'preview') showPreview(ev.id, String(ev.url ?? ''), ev.width)
  if (ev.ev === 'text' && !ev.sub) renameFromReply(agent, String(ev.text ?? ''))
  if (ev.ev === 'tool_result') state.fileTick++
  if (ev.ev === 'init' && agent.apiBilled) state.showCost = true

  // Pages showing a local file the agent just changed (or one beside it) reload.
  if (agent.touched) {
    const changed = agent.touched
    agent.touched = null
    for (const p of Object.values(state.panes)) {
      if (p.type !== 'web' || !p.url?.startsWith('file://')) continue
      const dir = decodeURIComponent(p.url.slice(7)).replace(/[?#].*$/, '').replace(/\/[^/]*$/, '')
      if (changed.startsWith(dir + '/')) p.reloadTick = (p.reloadTick ?? 0) + 1
    }
  }
  // What happens out of sight is announced: in the window, and outside it when another app is in front.
  if (ev.ev === 'permission' || ev.ev === 'result') {
    const at = locate(ev.id)
    const watched = tab()?.focus === ev.id && state.windowFocused
    // Finished work is heard too, except a quick answer in the pane being looked at.
    if (ev.ev === 'result' && at && state.config.sound !== false && (!watched || ev.durationMs >= QUIET_UNDER_MS)) playDone(ev.ok !== false, state.config.chime)
    if (at && !watched) {
      const what = ev.ev === 'permission' ? 'Needs approval' : ev.ok === false ? 'Stopped or failed' : 'Done'
      if (ev.ev === 'result') agent.unread = true
      if (tab()?.focus !== ev.id) flash(`${at.space.name} / ${at.tab.name ?? `Tab ${at.ti + 1}`}: ${what}`)
      if (!state.windowFocused && state.config.notify !== false) {
        const last = [...agent.entries].reverse().find((e) => e.kind === 'assistant' && !e.sub)
        const body = ev.ev === 'permission' ? `${toolLabel(ev.tool)} ${toolSummary(ev.tool, ev.input ?? {}, agent.cwd, state.home)}` : last?.kind === 'assistant' ? last.text.trim().split('\n')[0] : ''
        api.notify({ title: `${at.space.name} — ${what}`, body: body.slice(0, 140), pane: ev.id })
      }
    }
  }
}

/** A turn shorter than this, watched as it ends, ends without a sound. */
const QUIET_UNDER_MS = 10_000

export async function init() {
  const s = await api.state()
  state.home = s.home
  state.fullscreen = !!s.fullscreen
  // (A main process from before this existed has neither; the window then counts as not full screen.)
  api.onFullscreen?.((full) => (state.fullscreen = full))
  // The traffic lights do not zoom with the page: what keeps clear of them divides by --zoom.
  const zoomTo = (f: number) => document.documentElement.style.setProperty('--zoom', String(f || 1))
  zoomTo(s.zoom ?? 1)
  api.onZoom?.((f) => {
    zoomTo(f)
    flash(`Text size ${Math.round(f * 100)}%`)
  })
  state.config = { ...state.config, ...s.config, agent: { ...state.config.agent, ...(s.config.agent ?? {}) } }
  if (state.config.show_cost) state.showCost = true
  applyTheme()
  applyFonts()
  state.usage = s.shared.usage ?? []
  state.usageAt = s.shared.usageAt ?? (state.usage.length ? Date.now() : null)
  state.models = s.shared.models ?? []
  state.commands = s.shared.commands ?? []

  const saved = s.workspace as { spaces: Space[]; panes: Record<string, Pane>; active: number; seq: number; sidebarFolded?: boolean } | null
  state.sidebarFolded = !!saved?.sidebarFolded
  if (saved?.spaces?.length) {
    state.spaces = saved.spaces
    state.panes = saved.panes
    // Names given before the kinds were called Agent and Preview everywhere.
    for (const p of Object.values(state.panes)) {
      if (p.type === 'agent' && p.title === 'agent') p.title = 'Agent'
      if (p.type === 'web' && p.title === 'web') p.title = 'Preview'
    }
    state.active = Math.min(saved.active ?? 0, saved.spaces.length - 1)
    state.seq = saved.seq ?? 1
    for (const pane of Object.values(state.panes)) {
      if (pane.type !== 'agent') continue
      const log = s.agents[pane.id] as any[] | undefined
      if (log) {
        // Still running in the main process: rebuild the conversation from its events.
        const d = state.config.agent
        const agent = newAgent(pane.id, pane.cwd, d.model, d.mode)
        agent.models = state.models
        agent.commands = state.commands
        for (const ev of log) applyEvent(agent, ev)
        agent.touched = null
        state.agents[pane.id] = agent
      } else if ((s.dormant?.[pane.id] as any[] | undefined)?.some((ev) => ev.ev === 'user')) {
        // From before the quit: shown as it was; its session starts again with the next message.
        const d = state.config.agent
        const agent = newAgent(pane.id, pane.cwd, d.model, d.mode)
        agent.models = state.models
        agent.commands = state.commands
        for (const ev of s.dormant[pane.id]) applyEvent(agent, ev)
        applyEvent(agent, { ev: 'restored' })
        agent.dormant = true
        agent.resuming = false
        state.agents[pane.id] = agent
      } else {
        startAgent(pane.id, pane.cwd)
      }
    }
    if (s.launched) await openSpaceFor(s.cwd)
  } else {
    await createSpace(null, s.cwd, null, null)
  }
  if (s.bridgeError) flash(s.bridgeError, true)
  api.onOpenSpace((cwd) => void openSpaceFor(cwd))

  api.onBridge(onBridge)
  setInterval(() => (state.now = Date.now()), 1000)

  // Looking at a pane is what clears its "finished" mark; the dock shows how many still want the user.
  state.windowFocused = document.hasFocus()
  window.addEventListener('focus', () => (state.windowFocused = true))
  window.addEventListener('blur', () => (state.windowFocused = false))
  watch(
    () => [tab()?.focus, state.windowFocused] as const,
    ([id, focused]) => {
      const agent = id && focused ? state.agents[id] : undefined
      if (agent) agent.unread = false
    },
    { immediate: true },
  )
  watch(
    () => Object.values(state.agents).filter(wantsUser).length,
    (n) => api.badge(n),
    { immediate: true },
  )
  api.onFocusPane((id) => focusPane(id))

  // The layout is saved as it changes; what runs in the panes lives in the main process.
  let timer: ReturnType<typeof setTimeout> | undefined
  watch(
    () => JSON.stringify({ spaces: state.spaces, panes: state.panes, active: state.active, seq: state.seq, sidebarFolded: state.sidebarFolded }),
    (json) => {
      clearTimeout(timer)
      timer = setTimeout(() => api.saveWorkspace(JSON.parse(json)), 300)
    },
  )
}

/** Paints the page in the configured theme (the terminals follow on their own). */
export function applyTheme() {
  const theme = themeById(state.config.theme)
  const root = document.documentElement
  for (const [k, v] of Object.entries(cssVars(theme))) root.style.setProperty(k, v)
  root.style.colorScheme = theme.light ? 'light' : 'dark'
}

/** Draws the window in the configured fonts (terminals follow on their own: TermPane). */
export function applyFonts() {
  const root = document.documentElement.style
  const { ui, mono } = fontStacks(state.config)
  if (ui) root.setProperty('--ui', ui)
  else root.removeProperty('--ui')
  if (mono) root.setProperty('--mono', mono)
  else root.removeProperty('--mono')
}

export function saveConfig() {
  api.saveConfig(JSON.parse(JSON.stringify(state.config)))
}

// ── keyboard actions with no place of their own ─────────────

/** The preview a key means: the focused pane if it is one, else the first in the tab. */
function previewHere(): Pane | undefined {
  const t = tab()
  const f = focusedPane()
  if (f?.type === 'web') return f
  return t ? leaves(t.layout).map((id) => state.panes[id]).find((p) => p?.type === 'web') : undefined
}

/** Moves the nearest divider beside the focused pane, along that side's axis, a step that way. */
function resizeToward(dir: Side) {
  const t = tab()
  if (!t || t.zoom) return
  const axis: Dir = dir === 'left' || dir === 'right' ? 'row' : 'col'
  const step = dir === 'right' || dir === 'down' ? 0.05 : -0.05
  const path: Layout[] = []
  const find = (l: Layout): boolean => {
    if ('pane' in l) return l.pane === t.focus
    path.push(l)
    if (find(l.a) || find(l.b)) return true
    path.pop()
    return false
  }
  find(t.layout)
  const node = [...path].reverse().find((n) => !('pane' in n) && n.dir === axis) as (Layout & { dir: Dir }) | undefined
  if (node) node.ratio = Math.min(0.88, Math.max(0.12, node.ratio + step))
}

/** Every split in the tab shares its room by how many panes each side holds. */
function equalize(l: Layout): number {
  if ('pane' in l) return 1
  const a = equalize(l.a)
  const b = equalize(l.b)
  l.ratio = a / (a + b)
  return a + b
}

/** Actions from the menu and ⌘K that the window has no other home for. True when handled. */
export function menuAction(action: string, arg?: unknown): boolean {
  const s = space()
  const t = tab()
  switch (action) {
    case 'help':
      state.overlay = state.overlay?.type === 'help' ? null : { type: 'help' }
      return true
    case 'space-step':
      if (state.spaces.length) state.active = (state.active + (arg as number) + state.spaces.length) % state.spaces.length
      return true
    case 'space':
      if ((arg as number) < state.spaces.length) state.active = arg as number
      return true
    case 'tab-move': {
      if (!s || s.tabs.length < 2) return true
      const to = s.active + (arg as number)
      if (to < 0 || to >= s.tabs.length) return true
      const [moved] = s.tabs.splice(s.active, 1)
      s.tabs.splice(to, 0, moved)
      s.active = to
      return true
    }
    case 'resize':
      resizeToward(arg as Side)
      return true
    case 'equalize':
      if (t) equalize(t.layout)
      return true
    case 'reload-preview': {
      const p = previewHere()
      if (p) p.reloadTick = (p.reloadTick ?? 0) + 1
      else flash('No preview in this tab to reload')
      return true
    }
    case 'web-nav': {
      // Back and forward only for a page in focus (they mean nothing elsewhere); the address goes to the tab's page.
      const p = arg === 'address' ? previewHere() : focusedPane()?.type === 'web' ? focusedPane() : undefined
      if (!p) return true
      if (t) t.focus = p.id
      p.nav = { what: arg as 'back' | 'forward' | 'address', at: Date.now() }
      return true
    }
  }
  return false
}
