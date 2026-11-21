// An agent pane's state, built from the bridge's events (and replayed from the main
// process's log when the window reopens).
import type { PermissionMode } from '../../../../bridge/src/protocol.ts'

export type AgentPhase = 'starting' | 'running' | 'responding' | 'waiting' | 'idle' | 'error' | 'closed'

export type Entry =
  | { kind: 'user'; text: string; notes: string[]; images: string[]; reviews: string[] }
  | { kind: 'assistant'; text: string; sub: string | null }
  | { kind: 'thinking'; text: string }
  | ToolEntry
  | { kind: 'notice'; text: string; error: boolean }
  | ShellEntry
  | { kind: 'done'; ok: boolean; cost: number; turns: number; secs: number; stopped?: boolean }

/** A command the user ran with `!` in the input: its output, and how it ended (code null while running, or when stopped by a signal). */
export interface ShellEntry {
  kind: 'shell'
  runId: string
  command: string
  output: string
  running: boolean
  code: number | null
  signal: string | null
  ms: number | null
}

/** Most of a command's output that goes along with the next message. */
export const SHELL_NOTE_MAX = 4000

/** Terminal colours and cursor moves, which a command may print even when told not to. */
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
export const plainText = (s: string) => s.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')

/** How a finished command reads to Claude, sent along with the next message. */
export function shellNote(e: ShellEntry): string {
  const out = plainText(e.output).trimEnd()
  const cut = out.length > SHELL_NOTE_MAX ? `… (earlier output left out)\n${out.slice(-SHELL_NOTE_MAX)}` : out
  const how = e.code === 0 ? 'exit code 0' : e.code !== null ? `exit code ${e.code}` : e.signal ? `stopped (${e.signal})` : 'did not start'
  return `The user ran a shell command in the working directory: \`${e.command}\` (${how})\n${cut ? '```\n' + cut + '\n```' : '(no output)'}`
}

/** A subagent's run as the session reports it: where it runs, how it ended, what it used. */
export interface TaskInfo {
  id: string
  /** It runs on while the conversation continues; its tool call returned without waiting for it. */
  background: boolean
  state: 'running' | 'completed' | 'failed' | 'stopped'
  tokens: number
  tools: number
  ms: number
  /** The tool it used last, for when its own calls are not shown. */
  last: string | null
  /** What it reported at the end (a background run's result comes here, not as the tool's result). */
  summary: string
  endedAt: number | null
}

export interface ToolEntry {
  kind: 'tool'
  toolUseId: string
  name: string
  input: Record<string, any>
  status: 'running' | 'ok' | 'err'
  result: string
  images: string[]
  /** The subagent call (its tool-use id) this was made under; null in the main conversation. */
  sub: string | null
  open: boolean
  /** For a subagent call: what that subagent said and did, in order. */
  children: Entry[]
  startedAt: number | null
  endedAt: number | null
  task: TaskInfo | null
  /** A SendMessage that woke a subagent up again: what that subagent was started as. */
  resumed?: { title: string; type: string }
}

export interface Permission {
  reqId: string
  tool: string
  input: Record<string, any>
  reason: string | null
  /** The call being asked about. */
  toolUseId: string | null
  /** Asked by a subagent rather than the main conversation. */
  fromSub: boolean
  /** What "always allow" would allow, in words ("Bash(npm test:*) in this project"); null: nothing to remember. */
  always: string | null
}

export interface Attachment {
  path: string
  label: string
  /** What a picked page area is; sent after the typed text. */
  note?: string
  /** 'review': comments on a diff rather than a picture; `note` is their text and `path` only a key. */
  kind?: 'review'
}

export interface SlashCommand {
  name: string
  description: string
  argumentHint: string
}

export interface ModelInfo {
  value: string
  resolvedModel?: string
  displayName: string
  description: string
}

/**
 * The name the model chip shows for models[i]. Default also says which model it is: the one the
 * session reported running (once it has started), else the one Default stands for now.
 */
export function modelLabel(models: ModelInfo[], i: number, running: string | null): string {
  const m = models[i]
  if (!m) return running ?? 'default'
  const name = m.displayName.replace(' (recommended)', '')
  if (m.value !== 'default') return name
  const actual = running && running !== 'default' ? running : m.resolvedModel
  if (!actual) return name
  const others = models.filter((o) => o !== m)
  const real = others.find((o) => o.value === actual) ?? others.find((o) => o.resolvedModel === actual)
  return `${name} (${real?.displayName ?? actual})`
}

export interface Agent {
  id: string
  cwd: string
  phase: AgentPhase
  /** Whether a message has been sent in this session. */
  asked: boolean
  model: string | null
  modelChoice: string | null
  permMode: PermissionMode
  cost: number
  turns: number
  /** The user asked to stop this turn: its end is an interruption, not a failure. */
  stopping?: boolean
  entries: Entry[]
  streaming: string
  pending: Permission[]
  activity: string | null
  /** When the agent last wrote to the user (or the turn began): how long it has worked without a word. */
  saidAt: number | null
  turnStarted: number | null
  /** The latest thing the agent made or runs that a web pane can show. */
  preview: { kind: 'url' | 'file'; value: string } | null
  /** A file it just wrote, until pages showing it have reloaded. */
  touched: string | null
  /** Each file it edited → the copy taken just before its first edit (null: the file was new). */
  baselines: Record<string, string | null>
  models: ModelInfo[]
  commands: SlashCommand[]
  input: string
  attachments: Attachment[]
  /** Commands run with `!` since the last message, as they go along with the next one. */
  shellNotes: string[]
  apiBilled: boolean
  /** The Claude Code session behind the conversation, by which it can be taken up again. */
  sessionId: string | null
  /** Shown from before the app last quit; its session starts again with the next message. */
  dormant: boolean
  /** Its session is being started again and has not answered yet. */
  resuming: boolean
  /** It finished a turn while the user was looking elsewhere. */
  unread: boolean
  /** What it is working on, in a few words (made from each request by a small model). */
  summary: string | null
  /** What the user might say next, guessed after the last turn: offered in the empty input. */
  suggestion?: string | null
  /** Its to-do list, as it last wrote it. */
  todos: Todo[]
  /** The request being named, until the agent's first reply has named it again (not kept). */
  naming: { text: string; images: string[]; context?: string; turn: number } | null
  /** The message just sent, as typed, until the agent answers it: stopped before then, it goes back to the input (not kept). */
  unanswered?: { text: string; attachments: Attachment[] } | null
}

export interface Todo {
  content: string
  /** The same, as what is being done ("Fixing …"). */
  activeForm?: string
  status: 'pending' | 'in_progress' | 'completed'
}

export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto']
/** One of the modes offered (what a user typed after /mode, say). */
export const isPermissionMode = (s: string): s is PermissionMode => (PERMISSION_MODES as string[]).includes(s)
/** How each permission mode reads on screen: a short name and what it lets Claude do. */
export const PERMISSION_INFO: Record<string, { name: string; desc: string }> = {
  default: { name: 'Ask first', desc: 'Asks before editing files or running commands' },
  acceptEdits: { name: 'Accept edits', desc: 'Edits files without asking; asks before commands' },
  plan: { name: 'Plan only', desc: 'Reads and plans; changes nothing until the plan is approved' },
  auto: { name: 'Auto', desc: 'Approves safe actions itself and asks about risky ones' },
}
export const permissionName = (mode: string) => PERMISSION_INFO[mode]?.name ?? mode

export function newAgent(id: string, cwd: string, model: string, mode: string): Agent {
  const choice = model && model !== 'default' ? model : null
  return {
    id,
    cwd,
    phase: 'starting',
    asked: false,
    model: choice,
    modelChoice: choice,
    // From the settings file, as written there.
    permMode: (mode || 'default') as PermissionMode,
    cost: 0,
    turns: 0,
    entries: [],
    streaming: '',
    pending: [],
    activity: null,
    saidAt: null,
    turnStarted: null,
    preview: null,
    touched: null,
    baselines: {},
    models: [],
    commands: [],
    input: '',
    attachments: [],
    shellNotes: [],
    apiBilled: false,
    sessionId: null,
    dormant: false,
    resuming: false,
    unread: false,
    summary: null,
    todos: [],
    naming: null,
    unanswered: null,
  }
}

export const isBusy = (a: Agent) => a.phase === 'starting' || a.phase === 'running' || a.phase === 'responding'

/** The first local dev-server address in some output ("Local: http://localhost:3000"). */
export function findLocalUrl(text: string): string | null {
  const plain = text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
  const m = plain.match(/http:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d+[^\s"'`\x07]*/)
  if (!m) return null
  return m[0].replace(/[/.,)]+$/, '').replace(/0\.0\.0\.0|\[::1?\]/, 'localhost')
}

/** A page published on claude.ai (a design canvas, a document, a small app), as an agent mentions it. */
export function findArtifactUrl(text: string): string | null {
  return /https:\/\/claude\.ai\/(?:code\/)?artifact\/[\w-]+/.exec(text)?.[0] ?? null
}

/** Whether a link is better shown in a web pane beside the conversation than in the browser. */
export const opensInPane = (url: string) => !!findArtifactUrl(url) || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(url)

export const fileUrl = (path: string) => 'file://' + path.split('/').map(encodeURIComponent).join('/')

/** A local picture as the page can load it. */
export const fileSrc = (path: string) => 'yagura-file://local' + path.split('/').map(encodeURIComponent).join('/')

const isHtml = (p: string) => /\.html?$/i.test(p)

function noteTool(a: Agent, name: string, input: Record<string, any>) {
  let file: string | null = null
  if (name === 'Write' || name === 'Edit') {
    const p = String(input.file_path ?? '')
    if (isHtml(p)) file = p
  } else if (name === 'Bash') {
    const command = String(input.command ?? '')
    const url = findLocalUrl(command)
    if (url) {
      a.preview = { kind: 'url', value: url }
      return
    }
    const words = command.split(/\s+/)
    const at = words.indexOf('open')
    const target = at >= 0 ? words.slice(at + 1).find((w) => !w.startsWith('-')) : undefined
    if (target && isHtml(target)) file = target.startsWith('/') ? target : `${a.cwd}/${target.replace(/^["']|["']$/g, '')}`
  }
  // A server, once seen, is kept over files written later: it is what serves them.
  if (file && a.preview?.kind !== 'url') a.preview = { kind: 'file', value: file }
}

function flushStreaming(a: Agent) {
  if (a.streaming) {
    a.entries.push({ kind: 'assistant', text: a.streaming, sub: null })
    a.streaming = ''
  }
}

// ── subagents ───────────────────────────────────────────────
// A subagent's messages name the tool call that started it. They are kept under that
// call rather than in the conversation's own list, so several running at once stay apart.

export const isAgentTool = (name: string) => name === 'Agent' || name === 'Task'
/** A row shown as a subagent: a call that started one, or a message that woke one up again
    (SendMessage to a finished subagent runs it on, its task tied to that call). */
export const isSubagent = (e: Entry): e is ToolEntry => e.kind === 'tool' && (isAgentTool(e.name) || (e.name === 'SendMessage' && !!e.task))

/** Every tool call, those made by subagents included. */
export function eachTool(list: Entry[], visit: (t: ToolEntry) => void) {
  for (const e of list) {
    if (e.kind !== 'tool') continue
    visit(e)
    if (e.children.length) eachTool(e.children, visit)
  }
}

/** The latest tool call that fits, searching subagents' calls too. */
export function findTool(list: Entry[], fits: (t: ToolEntry) => boolean): ToolEntry | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i]
    if (e.kind !== 'tool') continue
    if (fits(e)) return e
    const inner = e.children.length ? findTool(e.children, fits) : null
    if (inner) return inner
  }
  return null
}

export const toolById = (a: Agent, id: string | null | undefined) => (id ? findTool(a.entries, (t) => t.toolUseId === id) : null)

/** Where a message belongs: under the subagent call it came from, or in the conversation itself. */
const listFor = (a: Agent, sub: string | null | undefined) => toolById(a, sub)?.children ?? a.entries

/** A subagent call's state. One in the background outlives its tool call, which returns at once. */
export function subagentState(t: ToolEntry): 'running' | 'ok' | 'err' | 'stopped' {
  if (t.task?.background) {
    if (t.task.state === 'running') return t.status === 'err' ? 'err' : 'running'
    return t.task.state === 'completed' ? 'ok' : t.task.state === 'failed' ? 'err' : 'stopped'
  }
  return t.status
}

/** Subagent calls still at work, innermost included. */
export function runningSubagents(a: Agent): ToolEntry[] {
  const list: ToolEntry[] = []
  eachTool(a.entries, (t) => isSubagent(t) && subagentState(t) === 'running' && list.push(t))
  return list
}

/** Subagent calls (by tool-use id) held up by a request waiting for the user's answer. */
export function awaitingSubagents(a: Agent): Set<string> {
  const ids = new Set<string>()
  for (const p of a.pending) {
    const call = toolById(a, p.toolUseId)
    // Each subagent above the asking one is held up too.
    for (let t = call && toolById(a, call.sub); t; t = toolById(a, t.sub)) ids.add(t.toolUseId)
  }
  return ids
}

const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? ''

/** What a subagent is for, in a line: its description, or else how its instructions begin. */
export const subagentTitle = (t: ToolEntry) => String(t.input.description || '') || t.resumed?.title || firstLine(String(t.input.prompt ?? t.input.message ?? ''))
/** Titles of things side by side, told apart: the opening words they all share (when there are
    a good many) give way to "…", so where they differ is what shows. */
export function distinctTitles(titles: string[]): string[] {
  if (titles.length < 2) return titles
  const words = titles.map((t) => t.split(/(\s+)/))
  let n = 0
  while (words.every((w) => n < w.length - 1 && w[n] === words[0][n])) n++
  const shared = words[0].slice(0, n).join('')
  if (shared.trim().length < 10) return titles
  return titles.map((t) => '…' + t.slice(shared.length).trimStart())
}

/** The subagent's type, as it was started. */
export const subagentKind = (t: ToolEntry) => String(t.input.subagent_type || t.resumed?.type || 'agent')

/** What a running subagent did last; for one that started its own subagent, what that one did. */
export function subagentDoing(t: ToolEntry, cwd: string, home: string): string {
  for (let i = t.children.length - 1; i >= 0; i--) {
    const c = t.children[i]
    if (c.kind === 'assistant') return firstLine(c.text)
    if (c.kind !== 'tool') continue
    const line = `${toolLabel(c.name)} ${toolSummary(c.name, c.input, cwd, home)}`.trim()
    const inner = isSubagent(c) && subagentState(c) === 'running' ? subagentDoing(c, cwd, home) : ''
    return inner ? `${line} › ${inner}` : line
  }
  return t.task?.last ? toolLabel(t.task.last) : ''
}

function taskOf(a: Agent, ev: any): TaskInfo | null {
  const tool = toolById(a, ev.toolUseId) ?? findTool(a.entries, (t) => t.task?.id === ev.taskId)
  return tool?.task?.id === ev.taskId ? tool!.task : null
}

function endTask(task: TaskInfo, state: TaskInfo['state'], at: number | null) {
  if (task.state !== 'running') return
  task.state = state
  task.endedAt = at
}

const RESTORED = 'Previous conversation above (before the app quit)'

const shellRun = (a: Agent, runId: string) => a.entries.find((e): e is ShellEntry => e.kind === 'shell' && e.runId === runId)

/** Events by which the agent has started on the message: past them, stopping does not give it back. */
const ANSWERS = new Set(['delta', 'text', 'thinking', 'tool_use', 'permission', 'result', 'closed', 'error', 'restored'])

/**
 * Puts the message the agent had not yet answered back into the input, ahead of anything typed since,
 * so that stopping it leaves it to be edited and sent again. Says whether there was one.
 */
export function takeBackUnanswered(a: Agent): boolean {
  const m = a.unanswered
  if (!m) return false
  a.unanswered = null
  a.input = [m.text, a.input].filter((s) => s.trim()).join('\n')
  a.attachments = [...m.attachments, ...a.attachments]
  return true
}

export function applyEvent(a: Agent, ev: any) {
  if (ANSWERS.has(ev.ev)) a.unanswered = null
  switch (ev.ev) {
    case 'session_ready':
      if (ev.models?.length) a.models = ev.models
      if (ev.commands?.length) a.commands = ev.commands
      if (a.phase === 'starting' && !a.asked) a.phase = 'idle'
      break
    case 'init':
      a.sessionId = ev.sessionId ?? a.sessionId
      a.resuming = false
      a.model = ev.model
      a.permMode = ev.mode
      a.apiBilled = !!ev.apiKeySource && ev.apiKeySource !== 'none' && ev.apiKeySource !== 'oauth'
      if (a.phase === 'starting' && a.asked) a.phase = 'running'
      break
    case 'user':
      a.entries.push({ kind: 'user', text: ev.text, notes: ev.notes ?? [], images: ev.images ?? [], reviews: ev.reviews ?? [] })
      // The commands run before it went along with it.
      a.shellNotes = []
      a.saidAt = Date.now()
      // A new request: the name and the to-dos of the last one no longer say what it is doing.
      a.summary = null
      a.suggestion = null
      a.todos = []
      a.asked = true
      a.turnStarted = Date.now()
      if (a.phase !== 'waiting') a.phase = 'running'
      break
    case 'status':
      if (a.phase !== 'waiting') a.phase = 'running'
      break
    case 'shell_start':
      a.entries.push({ kind: 'shell', runId: ev.runId, command: String(ev.command ?? ''), output: '', running: true, code: null, signal: null, ms: null })
      break
    case 'shell_output': {
      const run = shellRun(a, ev.runId)
      // Only the end is shown while it runs; the whole (kept part) comes when it exits.
      if (run?.running) run.output = (run.output + String(ev.text ?? '')).slice(-200_000)
      break
    }
    case 'shell_done': {
      const run = shellRun(a, ev.runId)
      if (!run) break
      run.output = String(ev.output ?? '')
      run.running = false
      run.code = typeof ev.code === 'number' ? ev.code : null
      run.signal = ev.signal ?? null
      run.ms = ev.ms ?? null
      a.shellNotes.push(shellNote(run))
      break
    }
    case 'delta':
      a.streaming += ev.text
      if (a.phase !== 'waiting') a.phase = 'responding'
      break
    case 'text': {
      if (!ev.sub) {
        a.streaming = ''
        if (String(ev.text ?? '').trim()) a.saidAt = Date.now()
      }
      listFor(a, ev.sub).push({ kind: 'assistant', text: ev.text, sub: ev.sub ?? null })
      // A page it published and names is something to look at beside the conversation.
      const page = ev.sub ? null : findArtifactUrl(String(ev.text ?? ''))
      if (page) a.preview = { kind: 'url', value: page }
      break
    }
    case 'thinking':
      if (!ev.sub && String(ev.text ?? '').trim()) a.entries.push({ kind: 'thinking', text: ev.text })
      break
    case 'tool_use':
      flushStreaming(a)
      if (!ev.sub) a.activity = ev.name
      if (a.phase !== 'waiting') a.phase = 'running'
      noteTool(a, ev.name, ev.input ?? {})
      if (ev.name === 'TodoWrite' && !ev.sub && Array.isArray(ev.input?.todos)) a.todos = ev.input.todos
      listFor(a, ev.sub).push({
        kind: 'tool',
        toolUseId: ev.toolUseId,
        name: ev.name,
        input: ev.input ?? {},
        status: 'running',
        result: '',
        images: [],
        sub: ev.sub ?? null,
        open: false,
        children: [],
        startedAt: ev.at ?? null,
        endedAt: null,
        task: null,
      })
      break
    case 'tool_result': {
      const tool = toolById(a, ev.toolUseId)
      if (!tool) break
      tool.status = ev.isError ? 'err' : 'ok'
      tool.endedAt = ev.at ?? null
      // A subagent the call waited for is over with it; one in the background runs on.
      if (tool.task && (!tool.task.background || ev.isError)) endTask(tool.task, ev.isError ? 'failed' : 'completed', ev.at ?? null)
      tool.result = ev.text ?? ''
      tool.images = (ev.images ?? []).map((i: { path: string }) => i.path)
      if (!ev.isError) {
        const page = findArtifactUrl(tool.result)
        if (page) a.preview = { kind: 'url', value: page }
        // A server announces its address in the command's output; a written file is
        // news for any page showing it.
        if (tool.name.startsWith('Bash') || tool.name === 'TaskOutput') {
          const url = findLocalUrl(tool.result)
          if (url) a.preview = { kind: 'url', value: url }
        } else if (tool.name === 'Write' || tool.name === 'Edit') {
          a.touched = String(tool.input.file_path ?? '') || null
        }
      }
      break
    }
    case 'task': {
      const tool = toolById(a, ev.toolUseId)
      if (!tool) break
      if (tool.name === 'SendMessage') {
        // Woken up again: shown as that subagent, under its first title.
        const first = findTool(a.entries, (t) => isAgentTool(t.name) && t.task?.id === ev.taskId)
        if (!first) break
        tool.resumed = { title: subagentTitle(first), type: subagentKind(first) }
      } else if (!isAgentTool(tool.name)) break
      tool.task = { id: ev.taskId, background: !!ev.background, state: 'running', tokens: 0, tools: 0, ms: 0, last: null, summary: '', endedAt: null }
      break
    }
    case 'task_progress': {
      const task = taskOf(a, ev)
      if (!task) break
      task.tokens = ev.tokens ?? task.tokens
      task.tools = ev.tools ?? task.tools
      task.ms = ev.ms ?? task.ms
      task.last = ev.last ?? task.last
      break
    }
    case 'task_update': {
      const task = taskOf(a, ev)
      if (!task) break
      if (ev.background != null) task.background = !!ev.background
      if (ev.status === 'completed') endTask(task, 'completed', ev.at ?? null)
      else if (ev.status === 'failed') endTask(task, 'failed', ev.at ?? null)
      else if (ev.status === 'killed') endTask(task, 'stopped', ev.at ?? null)
      break
    }
    case 'task_done': {
      const task = taskOf(a, ev)
      if (!task) break
      task.tokens = ev.tokens ?? task.tokens
      task.tools = ev.tools ?? task.tools
      task.ms = ev.ms ?? task.ms
      task.summary = ev.summary ?? ''
      // The notification is the last word on how it ended.
      task.state = ev.status === 'completed' ? 'completed' : ev.status === 'failed' ? 'failed' : 'stopped'
      task.endedAt = task.endedAt ?? ev.at ?? null
      break
    }
    case 'permission':
      flushStreaming(a)
      a.phase = 'waiting'
      a.activity = ev.tool
      a.pending.push({ reqId: ev.reqId, tool: ev.tool, input: ev.input ?? {}, reason: ev.reason ?? null, toolUseId: ev.toolUseId ?? null, fromSub: !!ev.fromSub, always: ev.always ?? null })
      break
    case 'permission_cancel':
    case 'permission_answered': {
      const p = a.pending.find((x) => x.reqId === ev.reqId)
      a.pending = a.pending.filter((x) => x.reqId !== ev.reqId)
      if (ev.ev === 'permission_answered' && p && !ev.allow) {
        if (p.tool === 'ExitPlanMode') a.entries.push({ kind: 'notice', text: ev.message && ev.message !== 'Keep planning.' ? `Kept planning — ${ev.message}` : 'Kept planning', error: false })
        else a.entries.push({ kind: 'notice', text: ev.message ? `Denied: ${p.tool} — ${ev.message}` : `Denied: ${p.tool}`, error: true })
      }
      if (!a.pending.length && a.phase === 'waiting') a.phase = 'running'
      break
    }
    case 'result':
      flushStreaming(a)
      // `cost` is the session total so far; `turns` counts this turn only.
      a.entries.push({ kind: 'done', ok: ev.ok, cost: Math.max(0, ev.cost - a.cost), turns: ev.turns, secs: ev.durationMs / 1000, stopped: !ev.ok && !!a.stopping })
      a.stopping = false
      a.cost = ev.cost
      a.turns += ev.turns
      a.phase = 'idle'
      a.activity = null
      a.turnStarted = null
      break
    case 'suggestion':
      // For the turn just ended; one that comes after work has started again is stale.
      if (a.phase === 'idle') a.suggestion = String(ev.text ?? '').trim() || null
      break
    case 'mode':
      a.permMode = ev.mode
      break
    case 'summary':
      // Named for an earlier request (it came late): not this one's name.
      if (ev.turn != null && ev.turn !== requestCount(a)) break
      a.summary = String(ev.text ?? '') || a.summary
      break
    case 'models':
      a.models = ev.list
      break
    case 'commands':
      a.commands = ev.list
      break
    case 'restored': {
      // The app quit here. Whatever was under way then is over; the conversation itself goes on.
      flushStreaming(a)
      eachTool(a.entries, (t) => {
        if (t.status === 'running') t.status = 'err'
        if (t.task) endTask(t.task, 'stopped', null)
      })
      const last = a.entries[a.entries.length - 1]
      if (a.entries.length && !(last.kind === 'notice' && last.text === RESTORED)) a.entries.push({ kind: 'notice', text: RESTORED, error: false })
      a.pending = []
      a.activity = null
      a.turnStarted = null
      a.touched = null
      a.phase = 'idle'
      break
    }
    case 'baseline':
      if (!(ev.path in a.baselines)) a.baselines[ev.path] = ev.snapshot ?? null
      break
    case 'preview': {
      // What it asked to show stays its preview, so the pane can be opened again later.
      const shown = String(ev.url ?? '')
      if (shown) a.preview = /^[/~]/.test(shown) ? { kind: 'file', value: shown } : { kind: 'url', value: shown }
      break
    }
    case 'closed':
      if (a.dormant) break
      flushStreaming(a)
      a.phase = 'closed'
      a.pending = []
      a.entries.push({ kind: 'notice', text: 'Session ended', error: false })
      break
    case 'error':
      if (a.resuming) {
        // The old session could not be taken up (its file is gone, say): the next message starts a new one.
        a.resuming = false
        a.dormant = true
        a.sessionId = null
        a.phase = 'idle'
        a.pending = []
        a.turnStarted = null
        a.entries.push({ kind: 'notice', text: `Couldn't resume the previous conversation (${ev.message}). Send again to continue in a new conversation`, error: true })
        break
      }
      // Its session is not running (the failed start reports more than once); there is nothing to end.
      if (a.dormant) break
      a.phase = 'error'
      a.pending = []
      a.turnStarted = null
      a.entries.push({ kind: 'notice', text: ev.message, error: true })
      break
  }
}

// ── how tool calls read ─────────────────────────────────────

export function shortPath(p: string, cwd: string, home: string): string {
  if (p.startsWith(cwd + '/')) return p.slice(cwd.length + 1)
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

/** A tool's name as shown: yagura's own tools drop their MCP prefix, others read as server:tool. */
export function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  if (!m) return name
  return m[1] === 'yagura' ? m[2] : `${m[1]}:${m[2]}`
}

export function toolSummary(name: string, input: Record<string, any>, cwd: string, home: string): string {
  const s = (k: string) => String(input[k] ?? '')
  let text: string
  switch (name) {
    case 'Bash': {
      text = s('command').split(cwd + '/').join('').split(cwd).join('.')
      if (home) text = text.split(home).join('~')
      break
    }
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      text = shortPath(s('file_path'), cwd, home)
      break
    case 'Grep':
      text = `"${s('pattern')}" ${shortPath(s('path'), cwd, home)}`
      break
    case 'Glob':
      text = s('pattern')
      break
    case 'WebFetch':
      text = s('url')
      break
    case 'WebSearch':
      text = s('query')
      break
    case 'mcp__yagura__preview':
      text = shortPath(s('url'), cwd, home)
      break
    case 'mcp__yagura__browser_click':
    case 'mcp__yagura__browser_type':
    case 'mcp__yagura__browser_scroll': {
      const target = input.ref !== undefined ? `[${input.ref}]` : s('selector')
      text = [target, name.endsWith('type') ? JSON.stringify(s('text')) : s('direction')].filter(Boolean).join(' ')
      break
    }
    case 'mcp__yagura__browser_press':
      text = s('key')
      break
    case 'mcp__yagura__browser_visit':
      text = (input.pages ?? []).join(' ')
      break
    case 'mcp__yagura__browser_record_start':
      text = s('selector') || 'whole page'
      break
    case 'mcp__yagura__browser_record_stop':
    case 'mcp__yagura__browser_wait_for':
      text = [input.text && JSON.stringify(s('text')), input.gone && `gone ${JSON.stringify(s('gone'))}`, s('selector')].filter(Boolean).join(' ')
      break
    case 'Agent':
    case 'Task':
      text = s('description')
      break
    case 'TodoWrite':
      text = `${(input.todos ?? []).length} items`
      break
    default:
      text = String(Object.values(input).find((v) => typeof v === 'string') ?? '')
  }
  return text.split('\n').find((l) => l.trim())?.trim() ?? ''
}

/** The lines of a text; a final newline ends the last line rather than starting an empty one. */
export function linesOf(text: string): string[] {
  if (!text) return []
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** A line-level diff of an edit: lines shared at the start and end are context. */
export function editDiff(oldText: string, newText: string) {
  const a = linesOf(oldText)
  const b = linesOf(newText)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  return {
    before: a.slice(Math.max(0, head - 2), head),
    removed: a.slice(head, a.length - tail),
    added: b.slice(head, b.length - tail),
    after: a.slice(a.length - tail, a.length - tail + 2),
  }
}

/** What one turn changed on disk: the files its edits touched (its subagents' too) and the
    lines added and removed. `end` is the turn's closing entry; the turn starts after the request before it. */
export function turnChanges(entries: Entry[], end: number): { files: number; add: number; del: number } | null {
  let start = end
  while (start > 0 && entries[start - 1].kind !== 'user') start--
  const files = new Set<string>()
  let add = 0
  let del = 0
  eachTool(entries.slice(start, end), (t) => {
    if (t.status !== 'ok') return
    const path = String(t.input.file_path ?? t.input.notebook_path ?? '')
    if (t.name === 'Edit' || t.name === 'MultiEdit') {
      const edits = t.name === 'Edit' ? [t.input] : ((t.input.edits ?? []) as Record<string, unknown>[])
      for (const e of edits) {
        const d = editDiff(String(e.old_string ?? ''), String(e.new_string ?? ''))
        add += d.added.length
        del += d.removed.length
      }
    } else if (t.name === 'Write') add += linesOf(String(t.input.content ?? '')).length
    else if (t.name !== 'NotebookEdit') return
    if (path) files.add(path)
  })
  return files.size ? { files: files.size, add, del } : null
}

/** A turn's length: tenths under a minute, then minutes and seconds. */
export const fmtDuration = (secs: number) => (secs < 60 ? `${secs.toFixed(1)}s` : fmtElapsed(secs))

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** What a command's output comes to, in a line: the line that tells (an error, a test tally),
    else the last one — for builds and tests the end is what matters. */
export function outputGist(text: string, failed = false): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  if (!lines.length) return ''
  const telling = /\b(error|errors|failed|failing|fail|failure|panicked|exception|fatal)\b|✗|✘|\b(tests?|passed|passing)\b.*\d|\d+\s+(passed|failed|tests?)/i
  const hit = failed ? lines.find((l) => telling.test(l)) : lines.findLast((l) => telling.test(l))
  const line = hit ?? (failed ? lines[0] : lines[lines.length - 1])
  return lines.length > 1 ? `${line}  (${lines.length} lines)` : line
}

export function fmtElapsed(secs: number): string {
  secs = Math.max(0, Math.floor(secs))
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s`
}

/**
 * Runs in a web pane's page: the elements a picked area is about. The outermost ones
 * mostly inside it, or else what sits at its centre and what holds all of it.
 */
export const DESCRIBE_SELECTION = `(r) => {
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      if (e.id) { parts.unshift('#' + CSS.escape(e.id)); break; }
      let part = e.tagName.toLowerCase();
      const cls = [...e.classList].filter((c) => !/^[_-]|[0-9a-f]{6}/.test(c)).slice(0, 2);
      if (cls.length) part += cls.map((c) => '.' + CSS.escape(c)).join('');
      const sib = e.parentElement ? [...e.parentElement.children].filter((s) => s.tagName === e.tagName) : [];
      if (sib.length > 1) part += ':nth-of-type(' + (sib.indexOf(e) + 1) + ')';
      parts.unshift(part);
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };
  const visible = (el) => { const st = getComputedStyle(el); return st.display !== 'none' && st.visibility !== 'hidden'; };
  const inside = [...document.body.querySelectorAll('*')].filter((el) => {
    if (!visible(el)) return false;
    const b = el.getBoundingClientRect();
    if (b.width < 2 || b.height < 2) return false;
    const ix = Math.max(0, Math.min(b.right, r.x + r.width) - Math.max(b.left, r.x));
    const iy = Math.max(0, Math.min(b.bottom, r.y + r.height) - Math.max(b.top, r.y));
    return ix * iy >= 0.6 * b.width * b.height;
  });
  const set = new Set(inside);
  let picked = inside.filter((el) => { for (let p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false; return true; });
  if (picked.length === 0) {
    const center = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    let holder = center;
    while (holder && holder !== document.body) {
      const b = holder.getBoundingClientRect();
      if (b.left <= r.x && b.top <= r.y && b.right >= r.x + r.width && b.bottom >= r.y + r.height) break;
      holder = holder.parentElement;
    }
    picked = [center, holder].filter((e, i, a) => !!e && a.indexOf(e) === i);
  }
  return picked.slice(0, 8).map((el) => {
    const b = el.getBoundingClientRect();
    return {
      box: { x: b.left, y: b.top, width: b.width, height: b.height },
      selector: pathOf(el),
      text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
      html: el.outerHTML.replace(/\\s+/g, ' ').slice(0, 400),
    };
  });
}`

/** Runs in a web pane's page: the box of the element under a point, for the hover highlight. */
export const ELEMENT_BOX_AT = `(x, y) => {
  const el = document.elementFromPoint(x, y);
  if (!el || el === document.body || el === document.documentElement) return null;
  const b = el.getBoundingClientRect();
  return { x: b.left, y: b.top, width: b.width, height: b.height, tag: el.tagName.toLowerCase() };
}`

/** How many requests the conversation has had: the number of the one under way. */
export const requestCount = (a: Agent) => a.entries.reduce((n, e) => n + (e.kind === 'user' ? 1 : 0), 0)

/** What an agent asked for last (its first line), for when there is no summary yet. */
export function lastRequest(a: Agent): string {
  const e = [...a.entries].reverse().find((x) => x.kind === 'user')
  return e?.kind === 'user' ? (e.text.split('\n').find((l) => l.trim()) ?? '').trim() : ''
}

/** The step of its to-do list under way, and how far along the list is: "3/7". */
export function currentTodo(a: Agent): { text: string; step: string } | null {
  const now = a.todos.find((t) => t.status === 'in_progress')
  if (!now) return null
  const done = a.todos.filter((t) => t.status === 'completed').length
  return { text: now.activeForm || now.content, step: `${done + 1}/${a.todos.length}` }
}

/** What an agent at work is doing right now, in one line. */
export function agentDoing(a: Agent, home: string): string {
  if (a.phase === 'waiting') {
    const p = a.pending[0]
    return p ? `Needs approval: ${toolLabel(p.tool)} ${toolSummary(p.tool, p.input, a.cwd, home)}`.trim() : 'Needs approval'
  }
  if (a.phase === 'starting') return 'Starting…'
  const todo = currentTodo(a)
  if (todo) return `${todo.step} ${todo.text}`
  if (a.phase === 'responding') return 'Writing…'
  const running = findTool(a.entries, (t) => t.status === 'running' && !t.sub)
  if (running) return `${toolLabel(running.name)} ${toolSummary(running.name, running.input, a.cwd, home)}`.trim()
  return 'Thinking…'
}

// ── tool calls in a row, read as one line ───────────────────
// Reading, searching and running commands come in runs; the conversation shows a run as one
// line ("Read 3 files, ran 2 shell commands") that opens to the calls. Edits stay on rows of
// their own (their diffs are the point), and so do subagents.

const OWN_ROW = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** A tool call that goes into a run with its neighbours. */
export const isQuietTool = (e: Entry): e is ToolEntry => e.kind === 'tool' && !OWN_ROW.has(e.name) && !isSubagent(e)

export type Block = { kind: 'entry'; entry: Entry; index: number } | { kind: 'group'; key: string; items: Entry[]; tools: ToolEntry[] }

/** A conversation's entries, with each run of two or more quiet tool calls (thinking between them included) made one block. */
export function groupEntries(list: Entry[]): Block[] {
  const out: Block[] = []
  let i = 0
  while (i < list.length) {
    if (isQuietTool(list[i])) {
      let last = i
      for (let j = i; j < list.length && (isQuietTool(list[j]) || list[j].kind === 'thinking'); j++) if (isQuietTool(list[j])) last = j
      const items = list.slice(i, last + 1)
      const tools = items.filter(isQuietTool)
      if (tools.length >= 2) {
        out.push({ kind: 'group', key: tools[0].toolUseId, items, tools })
        i = last + 1
        continue
      }
    }
    out.push({ kind: 'entry', entry: list[i], index: i })
    i++
  }
  return out
}

/** What a run of tool calls did, in one line, as Claude Code says it: "Read 2 files, ran 3 shell commands". */
export function groupSummary(tools: ToolEntry[]): string {
  const files = new Set<string>()
  const counts = new Map<string, number>()
  const add = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1)
  for (const t of tools) {
    if (t.name === 'Read') {
      files.add(String(t.input.file_path ?? t.toolUseId))
      add('read')
    } else if (t.name === 'Grep' || t.name === 'Glob') add('search')
    else if (t.name === 'Bash' || t.name === 'BashOutput' || t.name === 'TaskOutput' || t.name === 'KillShell') add('run')
    else if (t.name === 'WebFetch') add('fetch')
    else if (t.name === 'WebSearch') add('web')
    else if (t.name === 'TodoWrite') add('todo')
    else if (t.name === 'mcp__yagura__preview') add('preview')
    else if (t.name === 'mcp__yagura__whiteboard') add('board')
    else if (t.name === 'mcp__yagura__whiteboard_parts') add('parts')
    else if (t.name.startsWith('mcp__yagura__browser_')) add('browser')
    else add(`other:${toolLabel(t.name)}`)
  }
  const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`
  const others = [...counts.keys()].filter((k) => k.startsWith('other:'))
  const parts: string[] = []
  for (const [k, c] of counts) {
    if (k === 'read') parts.push(`read ${n(files.size, 'file')}`)
    else if (k === 'search') parts.push(`searched for ${n(c, 'pattern')}`)
    else if (k === 'run') parts.push(`ran ${n(c, 'shell command')}`)
    else if (k === 'fetch') parts.push(`fetched ${n(c, 'URL')}`)
    else if (k === 'web') parts.push(`searched the web ${c === 1 ? 'once' : `${c} times`}`)
    else if (k === 'todo') parts.push('updated the to-do list')
    else if (k === 'preview') parts.push('showed a preview')
    else if (k === 'parts') parts.push('looked up the whiteboard parts')
    else if (k === 'board') parts.push(c === 1 ? 'drew a whiteboard' : `drew a whiteboard ${c} times`)
    else if (k === 'browser') parts.push(`used the preview ${c === 1 ? 'once' : `${c} times`}`)
    else if (others.length <= 2) parts.push(`used ${k.slice(6)} ${c === 1 ? 'once' : `${c} times`}`)
    else if (k === others[0]) parts.push(`used ${n(others.reduce((m, o) => m + counts.get(o)!, 0), 'other tool')}`)
  }
  const line = parts.join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}
