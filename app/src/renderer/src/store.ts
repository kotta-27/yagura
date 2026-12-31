// The window's state: spaces, tabs, the split layout of each tab, and the panes in it.
import { reactive, toRaw, watch } from 'vue'
import { applyEvent, canSwitchTo, requestCount, fileUrl, isBusy, isLocalModel, newAgent, permissionModes, permissionName, takeBackUnanswered, toolLabel, toolSummary } from './agent'
import { cssVars, themeById } from '../../shared/themes'
import { playDone } from './sound'
import type { Agent, Attachment, ModelInfo, SlashCommand } from './agent'
import { openPage } from './pages'
import type { WebPage } from './pages'
import { limitText, rateLimitOf } from './usage'
import type { RateLimit, UsageItem } from './usage'
import { arrange, besideOf, equalize, leaves, neighbor, resizeToward, splitAt, swapped, toEdge, without } from './layout'
import type { Dir, Layout, Side } from './layout'
import type { BrowserReply, BrowserRequest, PermissionMode } from '../../../../bridge/src/protocol.ts'
import { fontStacks } from './fonts'
import { needsPerson } from '../../shared/status'
import type { StatusItem } from '../../shared/status'
import { applyCouncil, councilRunning, newCouncil, stopCouncil } from './council'
import type { Council } from './council'

export type PaneType = 'agent' | 'term' | 'web' | 'diff' | 'team' | 'council'
export type { Dir, Layout, Rect, Side } from './layout'
export { arrange, leaves } from './layout'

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
  /** council: the question put to it and what its members said (council.ts). */
  council?: Council
  /** web: the Changes open as a tab beside the pages (a diff pane's id), and whether that tab is in front. */
  changes?: string
  changesShown?: boolean
  /** diff: which changes are shown, how, and the comments written on them so far. */
  scope?: DiffScope
  split?: boolean | null
  comments?: ReviewComment[]
  /** diff: the preview it is a tab of. Such a pane sits in no layout; it goes where its preview goes. */
  host?: string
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
export type DiffScope = 'work' | 'last' | 'pr' | 'agent'

export interface ReviewComment {
  id: number
  file: string
  /** The line it is about: on the new side, or on the old one for a removed line. */
  side: 'old' | 'new'
  line: number
  code: string
  text: string
}

export type { RateLimit, UsageItem } from './usage'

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
  /** Pane kinds that are kept but not offered unless named here (config.json): "team", "council". */
  labs?: string[]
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
  /** An agent pane whose input should take the keyboard now, though the pane may be focused already (`at` tells requests apart). */
  inputFocus: null as { id: string; at: number } | null,
  /** What each working folder's own tools say about it (shared/status.ts), by folder: the status bar and the sidebar show it. */
  status: {} as Record<string, { root: string; items: StatusItem[] }>,
  rateLimit: null as RateLimit | null,
  models: [] as ModelInfo[],
  /** Models on this machine (Ollama's); empty while it is not running. */
  localModels: [] as ModelInfo[],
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

const locate = (id: string) => {
  for (const [si, s] of state.spaces.entries()) {
    const ti = s.tabs.findIndex((t) => leaves(t.layout).includes(id))
    if (ti >= 0) return { si, ti, space: s, tab: s.tabs[ti] }
  }
  return null
}

/** Where a pane is: its own place, or, for Changes kept as a tab of a preview, the preview's. */
const placeOf = (id: string) => locate(state.panes[id]?.host ?? id)

/** Whether a pane is on screen: in the tab shown, not behind a zoomed pane, and (as a tab of a preview) in front there. */
export function onScreen(id: string): boolean {
  const host = state.panes[id]?.host
  if (host && !state.panes[host]?.changesShown) return false
  const at = locate(host ?? id)
  return !!at && at.si === state.active && at.ti === at.space.active && (!at.tab.zoom || at.tab.focus === (host ?? id))
}

// ── panes ───────────────────────────────────────────────────

const newId = () => `p${state.seq++}`

function createPane(type: PaneType, cwd: string, url?: string): Pane {
  const id = newId()
  const pane: Pane = { id, type, cwd, title: type === 'agent' ? 'Agent' : type === 'term' ? 'shell' : type === 'diff' ? 'Changes' : type === 'team' ? 'Team' : type === 'council' ? 'Council' : 'Preview' }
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
  if (type === 'council') pane.council = newCouncil()
  if (type === 'agent') startAgent(id, cwd)
  state.panes[id] = pane
  return pane
}

function startAgent(id: string, cwd: string) {
  const d = state.config.agent
  const agent = newAgent(id, cwd, d.model, d.mode)
  agent.models = state.models
  agent.commands = state.commands
  if (!permissionModes(agent).includes(agent.permMode)) agent.permMode = 'default'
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
  // Measured by its id: every tab stays mounted, and the focused pane of a hidden one measures 0.
  const box = t ? document.querySelector(`.pane[data-pane="${t.focus}"]`)?.getBoundingClientRect() : undefined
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
  if (pane.council && councilRunning(pane.council)) void api.agent({ cmd: 'council_stop', id })
  if (pane.changes) delete state.panes[pane.changes]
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

export function focusToward(dir: Side) {
  const t = tab()
  const next = t && neighbor(t.layout, t.focus, dir)
  if (next) t.focus = next
}

// ── rearranging panes ───────────────────────────────────────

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
  const moved = toEdge(t.layout, id, dir)
  if (!moved) return
  t.layout = moved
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

/**
 * Pane kinds that are frozen: kept working where one is open, offered in no menu unless config.json names them
 * in `labs`. They were built before it was settled what yagura is for (showing what a repository's own tools do
 * and letting the person step in, in the one pane beside the conversation); they go if they stay unused.
 */
const LABS: PaneType[] = ['team', 'council']
/** Whether a pane kind is offered when choosing what a pane shows. */
export const offered = (k: PaneType) => !LABS.includes(k) || !!state.config.labs?.includes(k)

/** What a pane of a kind is called. */
export const KIND_NAMES: Record<PaneType, string> = { agent: 'Agent', term: 'Terminal', web: 'Preview', diff: 'Changes', team: 'Team', council: 'Council' }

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
  // Sent with no turn under way, it can be taken back by stopping before the agent answers. One sent
  // during a turn waits its turn and goes to Claude even after a stop, so it is not offered back.
  agent.unanswered = agent.turnStarted == null ? { text: typed, attachments: [...agent.attachments] } : null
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
  takeBackUnanswered(agent)
  void api.agent({ cmd: 'interrupt', id: agent.id })
}

export function setMode(agent: Agent, mode?: PermissionMode) {
  const modes = permissionModes(agent)
  if (mode && !modes.includes(mode)) return flash(`${permissionName(mode)} needs Claude: a local model can't use it`, true)
  const next = mode ?? modes[(modes.indexOf(agent.permMode) + 1) % modes.length]
  agent.permMode = next
  // Before its session is started again, a choice is only remembered; starting applies it.
  if (!agent.dormant) void api.agent({ cmd: 'mode', id: agent.id, mode: next })
}

export function setModel(agent: Agent, value: string) {
  if (!canSwitchTo(agent, value)) return flash(isLocalModel(value) ? 'Open a new tab to use a local model: this conversation runs on Claude' : 'Open a new tab to use Claude: this conversation runs on a local model', true)
  agent.modelChoice = value === 'default' ? null : value
  agent.model = value
  // (The bridge does the same, and brings Auto back if it is Claude's turn again before anything is said.)
  if (!permissionModes(agent).includes(agent.permMode)) agent.permMode = 'default'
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
    pane.changesShown = false
    t.zoom = false
    t.focus = open
    return
  }
  place('web', 'row', found?.url ?? '')
}

/** Shows a page an agent asked for: in a web pane of its tab if there is one, else in a new one beside it. */
export function showPreview(agentId: string, url: string, width?: number | null, board = false) {
  const at = locate(agentId)
  if (!at || !url) return
  const open = leaves(at.tab.layout).find((id) => state.panes[id]?.type === 'web')
  if (open && board) {
    // A whiteboard opens in a page tab of its own, leaving the page the preview was showing;
    // drawn again, its tab comes forward and reloads.
    const pane = state.panes[open]
    if (openPage(pane, url)) pane.goTick = (pane.goTick ?? 0) + 1
    at.tab.zoom = false
    return
  }
  if (open) {
    const pane = state.panes[open]
    if (width) pane.viewport = screenOf(width)
    pane.url = url
    pane.goTick = (pane.goTick ?? 0) + 1
    pane.changesShown = false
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
  const answer = (r: BrowserReply) => void api.agent({ cmd: 'browser_result', id: ev.id, reqId: ev.reqId, ...r })
  const at = locate(ev.id)
  const web = at && leaves(at.tab.layout).find((id) => state.panes[id]?.type === 'web')
  // A preview the agent has just opened takes a moment before its page can be reached.
  for (let i = 0; web && !webviews.has(web) && state.panes[web] && i < 50; i++) await new Promise((r) => setTimeout(r, 100))
  const wcId = web ? webviews.get(web) : undefined
  if (!web || wcId === undefined) return answer({ ok: false, text: 'No preview is open beside this conversation. Show a page with the preview tool first' })
  if (!state.panes[web].url) return answer({ ok: false, text: 'The preview has no page yet. Show one with the preview tool first' })
  const { ev: _ev, id: _id, reqId: _reqId, ...request } = ev
  // The bridge's events are not typed yet; what it sends with a browser event is a BrowserRequest (bridge/src/main.ts askBrowser).
  answer(await api.actWeb(wcId, request as BrowserRequest))
}

/** Moves a web pane on to the next of the usual screens. */
export function nextScreen(pane: Pane) {
  const at = SCREENS.findIndex((x) => (x.view?.width ?? 0) === (pane.viewport?.width ?? 0))
  pane.viewport = SCREENS[(at + 1) % SCREENS.length].view
}

/** The agent that takes what a pane hands over: one in its tab, else in its space, else a new one below it. */
function agentBeside(paneId: string): Agent | null {
  // Changes kept as a tab of a preview: the agent goes beside the preview.
  const anchor = state.panes[paneId]?.host ?? paneId
  const at = locate(anchor)
  if (!at) return null
  const usable = (id: string) => {
    const a = state.agents[id]
    return !!a && a.phase !== 'closed' && a.phase !== 'error'
  }
  let target = leaves(at.tab.layout).find(usable) ?? at.space.tabs.flatMap((t) => leaves(t.layout)).find(usable)
  if (!target) {
    const pane = createPane('agent', at.space.cwd)
    at.tab.layout = splitAt(at.tab.layout, anchor, pane.id, 'col')
    at.tab.zoom = false
    target = pane.id
  }
  return state.agents[target]
}

/**
 * Answers what a status item asks of the person: quotes it into the input of the folder's agent and goes
 * there. yagura writes nothing back itself; the agent, which runs the repository's tools, takes the answer
 * and they record it.
 */
export function replyToStatus(item: StatusItem) {
  const from = focusedPane()
  const agent = from && agentBeside(from.id)
  if (!agent) return
  const quote = `> ${item.label}: ${item.needs || 'needs you'}\n`
  if (!agent.input.includes(quote)) agent.input = agent.input.trim() ? `${agent.input.replace(/\n*$/, '')}\n\n${quote}` : quote
  focusPane(agent.id)
  state.inputFocus = { id: agent.id, at: Date.now() }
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

/**
 * Shows the changes on the right, on a scope if given: the tab's Changes pane if it has one; else as
 * a tab of the tab's preview (the one right of the focused pane first), so the layout stays as it is;
 * else in a new pane split off to the right of the focused one.
 */
export function openDiff(scope?: DiffScope) {
  const s = space()
  const t = tab()
  const inTab = t ? leaves(t.layout) : []
  const open = inTab.find((id) => state.panes[id]?.type === 'diff')
  const web = t && [t.focus, neighbor(t.layout, t.focus, 'right'), ...inTab].find((id) => id && state.panes[id]?.type === 'web')
  let pane: Pane | undefined
  if (t && open) {
    t.zoom = false
    t.focus = open
    pane = state.panes[open]
  } else if (s && t && web) {
    const host = state.panes[web]
    pane = host.changes ? state.panes[host.changes] : undefined
    if (!pane) {
      pane = createPane('diff', s.cwd)
      pane.host = web
      host.changes = pane.id
    }
    host.changesShown = true
    t.zoom = false
    t.focus = web
  } else {
    pane = place('diff', t ? 'row' : 'tab')
  }
  if (pane && scope) pane.scope = scope
}

/** What a folder's tools say about it. */
export const statusOf = (cwd: string | undefined): StatusItem[] => (cwd ? (state.status[cwd]?.items ?? []) : [])
/** How many things in a space wait for the person: its own folder's, and those of its panes elsewhere (worktrees). */
export function waitingIn(s: Space): StatusItem[] {
  const cwds = new Set([s.cwd, ...s.tabs.flatMap((t) => leaves(t.layout)).map((id) => state.panes[id]?.cwd)])
  const roots = new Set<string>()
  const out: StatusItem[] = []
  for (const cwd of cwds) {
    const f = cwd ? state.status[cwd] : undefined
    if (!f || roots.has(f.root)) continue
    roots.add(f.root)
    out.push(...f.items.filter(needsPerson))
  }
  return out
}
/** Opens what a status item points to in the pane beside the conversation (the one right pane). */
export function openStatus(cwd: string, item: StatusItem) {
  const f = state.status[cwd]
  if (!item.open || !f) return
  const url = /^[a-z]+:\/\//i.test(item.open) ? item.open : fileUrl(item.open.startsWith('/') ? item.open : `${f.root}/${item.open}`)
  const t = tab()
  const web = t && leaves(t.layout).find((id) => state.panes[id]?.type === 'web')
  if (web) {
    const pane = state.panes[web]
    pane.url = url
    pane.goTick = (pane.goTick ?? 0) + 1
  } else place('web', t ? 'row' : 'tab', url)
}

/** Puts a question to a council pane's members (bridge: runCouncil). */
export function askCouncil(pane: Pane, question: string) {
  if (!pane.council || councilRunning(pane.council)) return
  // Shown at once; the bridge's own "start" fills in the members.
  Object.assign(pane.council, newCouncil(), { question, phase: 'opening', startedAt: Date.now() })
  void api.agent({ cmd: 'council', id: pane.id, cwd: pane.cwd, question, model: state.config.agent.model === 'default' ? null : state.config.agent.model })
}

/** Ends a council under way; what has been said stays. */
export function endCouncil(pane: Pane) {
  if (!pane.council || !councilRunning(pane.council)) return
  stopCouncil(pane.council)
  void api.agent({ cmd: 'council_stop', id: pane.id })
}

/** Closes the Changes kept as a tab of a preview; the page it was over comes back. */
export function closeChanges(webPaneId: string) {
  const host = state.panes[webPaneId]
  if (!host?.changes) return
  delete state.panes[host.changes]
  host.changes = undefined
  host.changesShown = false
}

/** Each file the agents of a pane's space edited, with the copy from before the first edit. */
export function baselinesNear(paneId: string): { path: string; snapshot: string | null }[] {
  const at = placeOf(paneId)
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
    state.rateLimit = rateLimitOf(ev)
    if (ev.status !== before && ev.status !== 'allowed') flash(limitText(state.rateLimit, state.now), ev.status === 'rejected')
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
  if (ev.ev === 'local_models') return void (state.localModels = ev.list)
  // A council's steps go to the pane that asked.
  if (ev.ev === 'council') {
    const c = state.panes[ev.id]?.council
    if (c) applyCouncil(c, ev)
    return
  }
  const agent = state.agents[ev.id]
  if (!agent) return
  if (ev.ev === 'browser') return void actInPreview(ev)
  applyEvent(agent, ev)
  // Only as it happens: a replayed conversation must not open panes again.
  if (ev.ev === 'preview') showPreview(ev.id, String(ev.url ?? ''), ev.width, !!ev.board)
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
  // The folders in use are watched for what their repositories' tools say; told again whenever the set changes.
  api.onStatus?.((all) => (state.status = all))
  watch(
    () => [...new Set([...state.spaces.map((x) => x.cwd), ...Object.values(state.panes).map((p) => p.cwd)])].sort().join('\n'),
    (cwds) => void api.watchStatus?.(cwds ? cwds.split('\n') : []).then((all) => (state.status = all)),
    { immediate: true },
  )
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
  state.localModels = s.shared.localModels ?? []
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
      // A council that was under way when the window went: its members' answers no longer come here.
      if (p.council && councilRunning(p.council)) {
        stopCouncil(p.council)
        void api.agent({ cmd: 'council_stop', id: p.id })
      }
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
        // The models on offer are today's, not those of the day it was last open (yagura may have been updated since).
        agent.models = state.models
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
      // The nearest divider beside the focused pane, along that side's axis, a step that way.
      if (t && !t.zoom) resizeToward(t.layout, t.focus, arg as Side)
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
