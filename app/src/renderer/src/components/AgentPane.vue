<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import DiffView from './DiffView.vue'
import Icon from './Icon.vue'
import SubagentCard from './SubagentCard.vue'
import ToolGroup from './ToolGroup.vue'
import ToolRow from './ToolRow.vue'
import { awaitingSubagents, canSwitchTo, eachTool, fileSrc, groupEntries, plainText, fmtDuration, fmtElapsed, isBusy, isSubagent, modelLabel as modelName, plural, opensInPane, PERMISSION_INFO, PERMISSION_MODES, isPermissionMode, permissionName, runningSubagents, shortPath, subagentKind, subagentTitle, toolById, toolLabel, toolSummary, turnChanges } from '../agent'
import type { ModelInfo } from '../agent'
import { ranked } from '../fuzzy'
import { render } from '../markdown'
import { limitText } from '../usage'
import { answer, interrupt, mayTakeFocus, openDiff, runShell, sendMessage, setMode, setModel, showPreview, state, stopShell, tilde } from '../store'
import type { Pane } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const api = window.yagura
const agent = computed(() => state.agents[props.pane.id])

// ── conversation ────────────────────────────────────────────


/** Links in answers never replace this window: they open in a web pane or in the real browser. */
function onLink(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  e.preventDefault()
  const href = a.getAttribute('href') ?? ''
  if (!/^https?:/.test(href)) return
  // A local server or a page on claude.ai opens beside the conversation; ⌘-click sends any link to the browser.
  if (opensInPane(href) && !e.metaKey) showPreview(agent.value.id, href)
  else api.openUrl(href)
}

// The view follows new text while it is at the bottom. Any move up by the user stops that at
// once — judged by distance alone, a slow trackpad scroll stayed "near the bottom" and was
// pulled back down by the next piece of text — and reaching the bottom again resumes it.
const scroller = ref<HTMLElement>()
let stick = true
let lastTop = 0
/** Far enough up to want a way back down; `unseen` once something new came in meanwhile. */
const away = ref(false)
const unseen = ref(false)
function onScroll() {
  const el = scroller.value!
  const gap = el.scrollHeight - el.scrollTop - el.clientHeight
  if (gap < 4) stick = true
  else if (el.scrollTop < lastTop) stick = false
  lastTop = el.scrollTop
  away.value = gap > 120
  if (!away.value) unseen.value = false
}
function onWheel(e: WheelEvent) {
  if (e.deltaY < 0) stick = false
}
/** A `!` command's output grows (and its row settles) without a new entry: followed like streamed text. */
const shellTail = computed(() => {
  const last = agent.value?.entries.at(-1)
  return last?.kind === 'shell' ? `${last.output.length}:${last.running}` : ''
})
watch(
  () => [agent.value?.entries.length, agent.value?.streaming, agent.value?.pending.length, agent.value?.phase, shellTail.value],
  () => {
    if (stick) nextTick(toBottom)
    else unseen.value = true
  },
)
function toBottom() {
  const el = scroller.value
  if (el) el.scrollTop = el.scrollHeight
}
// A pane in a tab not in view has no size, so following does nothing there (a pane opened in a
// tab behind, or one written to while away, came back scrolled to the top). It catches up as
// soon as it is shown, and whenever its size changes.
const sized = new ResizeObserver(() => stick && scroller.value?.clientHeight && toBottom())
onBeforeUnmount(() => sized.disconnect())
// A picture (a tool's screenshot, an image the user sent) has its height only once it has loaded — after the view
// followed what came in, and a screenshot comes as a tool's result, which adds no line to follow at all.
function onLoaded(e: Event) {
  if (stick && e.target instanceof HTMLImageElement) toBottom()
}
function toLatest() {
  const el = scroller.value!
  stick = true
  unseen.value = false
  el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
}

// ── subagents ───────────────────────────────────────────────

/** Subagents the agent itself started that are still at work (theirs show inside their rows). */
/** The conversation as shown: runs of tool calls folded into one line each. */
const blocks = computed(() => groupEntries(agent.value?.entries ?? []))

const subagents = computed(() => (agent.value ? runningSubagents(agent.value).filter((t) => !t.sub) : []))

/** The subagent call a request for approval came from, if one did. */
function askedBy(toolUseId: string | null) {
  const a = agent.value
  const call = a && toolById(a, toolUseId)
  return (a && call && toolById(a, call.sub)) || null
}
/** Subagent calls with a request waiting: their rows say so. */
provide(
  'awaitingSubagents',
  computed(() => (agent.value ? awaitingSubagents(agent.value) : new Set<string>())),
)
const pendingFrom = computed(() => {
  const p = agent.value?.pending[0]
  if (!p) return ''
  const t = askedBy(p.toolUseId)
  if (t) return `${subagentKind(t)}: ${subagentTitle(t)}`
  return p.fromSub ? 'subagent' : ''
})

/** Seconds without a word from the agent after which the status line says so. */
const QUIET_AFTER_S = 30

const working = computed(() => {
  const a = agent.value
  if (!a || !a.asked || !isBusy(a)) return null
  const running = [...a.entries].reverse().find((e) => e.kind === 'tool' && e.status === 'running')
  // Subagents the turn is waiting on; ones left in the background are counted below the input instead.
  const subs = subagents.value.filter((t) => t.status === 'running')
  let verb = 'Thinking…'
  let detail = ''
  if (a.phase === 'starting') verb = 'Starting Claude Code…'
  else if (a.phase === 'responding') verb = 'Writing…'
  else if (subs.length) {
    verb = subs.length > 1 ? `${subs.length} subagents working…` : 'subagent working…'
    detail = subs.length > 1 ? '' : String(subs[0].input.description ?? '')
  } else if (running?.kind === 'tool') {
    verb = `Running ${toolLabel(running.name)}…`
    detail = toolSummary(running.name, running.input, a.cwd, state.home)
  } else if (a.phase !== 'starting') {
    // Between tools, what it last did: "Thinking…" alone says nothing about where the work is.
    const last = [...a.entries].reverse().find((e) => e.kind === 'tool' && !e.sub)
    if (last?.kind === 'tool' && a.entries.indexOf(last) > a.entries.findLastIndex((e) => e.kind === 'user')) {
      const what = toolSummary(last.name, last.input, a.cwd, state.home)
      detail = `after ${toolLabel(last.name)}${what ? ' ' + what : ''}`
    }
  }
  if (a.stopping) {
    verb = 'Stopping…'
    detail = ''
  }
  // Tool calls this turn, subagents' own included.
  let from = a.entries.length
  while (from > 0 && a.entries[from - 1].kind !== 'user') from--
  let tools = 0
  eachTool(a.entries.slice(from), () => tools++)
  // Working a while without a word to the user: said, so it is plain (and the agent is asked to say something, by the bridge).
  const silent = a.saidAt && a.phase !== 'responding' ? (state.now - a.saidAt) / 1000 : 0
  return { verb, detail, tools, elapsed: fmtElapsed((state.now - (a.turnStarted ?? state.now)) / 1000), quiet: silent >= QUIET_AFTER_S ? fmtElapsed(silent) : '' }
})

function showImage(path: string, label?: string) {
  state.overlay = { type: 'image', src: fileSrc(path), label: label ?? path.split('/').pop() ?? '' }
}

/** A usage limit near or reached, until its window resets. */
/** The limit in a line; computed, so the pane is drawn again only when the words change, not every second. */
const limitLine = computed(() => (state.rateLimit ? limitText(state.rateLimit, state.now) : ''))
const limitShown = computed(() => {
  const r = state.rateLimit
  return !!r && r.status !== 'allowed' && (!r.resetsAt || r.resetsAt > state.now)
})

/** The guess at the next message, offered while nothing is typed, asked or under way. */
/**
 * `!` typed (or pasted) at the start of the input turns it into a shell command, run in the agent's
 * folder instead of sent to Claude. The `!` becomes the input's mark; Backspace in an empty input
 * turns it back, and so does running the command.
 */
const shellMode = ref(false)
watch(
  () => agent.value?.input,
  (text) => {
    if (shellMode.value || !text || !/^[!！]/.test(text)) return
    shellMode.value = true
    agent.value.input = text.slice(1)
  },
)

const suggested = computed(() => {
  const a = agent.value
  return a && !shellMode.value && !a.input && !a.attachments.length && !a.pending.length && a.phase === 'idle' ? (a.suggestion ?? '') : ''
})

// ── to-dos ──────────────────────────────────────────────────

/** Shown while the list is being worked through, and while the turn that made it goes on. */
const showTodos = computed(() => !!agent.value?.todos.length && (busy.value || agent.value.todos.some((t) => t.status !== 'completed')))
const todosOpen = ref(true)
const todoDone = computed(() => agent.value?.todos.filter((t) => t.status === 'completed').length ?? 0)
const todoNow = computed(() => {
  const list = agent.value?.todos ?? []
  const now = list.find((t) => t.status === 'in_progress') ?? list.find((t) => t.status === 'pending')
  return now ? now.activeForm || now.content : 'All done'
})

// ── approvals ───────────────────────────────────────────────

const pending = computed(() => agent.value?.pending[0])
const denying = ref(false)
// The letter keys answer only a question that has been on screen a moment, and not in the middle
// of typing: a message begun as the question came in ("also…") must not answer it. "Always" is
// asked twice.
const SETTLE_MS = 600
let shownAt = 0
let typedAt = 0
watch(
  () => pending.value?.reqId,
  () => {
    shownAt = Date.now()
    armedAlways.value = false
    denying.value = false
  },
)
const armedAlways = ref(false)
let armTimer: ReturnType<typeof setTimeout> | undefined
function armAlways() {
  armedAlways.value = true
  clearTimeout(armTimer)
  armTimer = setTimeout(() => (armedAlways.value = false), 2000)
}
const reason = ref('')
const reasonInput = ref<HTMLInputElement>()

function startDeny() {
  denying.value = true
  reason.value = ''
  nextTick(() => reasonInput.value?.focus())
}
function deny() {
  answer(agent.value, false, false, reason.value.trim() || undefined)
  denying.value = false
  nextTick(() => input.value?.focus())
}
function cancelDeny() {
  denying.value = false
  nextTick(() => input.value?.focus())
}

// ── composer ────────────────────────────────────────────────

const input = ref<HTMLTextAreaElement>()
const LOCAL = [
  { name: 'model', description: 'Switch model', argumentHint: '[model]' },
  { name: 'mode', description: 'Switch permission mode', argumentHint: `[${PERMISSION_MODES.join('|')}]` },
]

const completions = computed(() => {
  // A shell command's /usr/bin is a path, not a slash command.
  const m = shellMode.value ? null : agent.value?.input.match(/^\/(\S*)$/)
  if (!m) return []
  const session = (agent.value.commands.length ? agent.value.commands : state.commands).filter((c) => !LOCAL.some((l) => l.name === c.name))
  return [...LOCAL, ...session].filter((c) => c.name.startsWith(m[1])).slice(0, 60)
})
const slashSel = ref(0)
watch(completions, () => (slashSel.value = 0))

// "@" completes a file's name from the pane's folder.
const caret = ref(0)
const fileList = ref<string[]>([])
const fileSel = ref(0)
/** The "@…" that Esc dismissed; typing on brings the list back. */
const dismissed = ref('')
let listedAt = 0
const track = () => (caret.value = input.value?.selectionStart ?? 0)
const mention = computed(() => {
  const before = (agent.value?.input ?? '').slice(0, caret.value)
  const m = /(?:^|\s)@([^\s@]*)$/.exec(before)
  return m ? { query: m[1], start: before.length - m[1].length - 1 } : null
})
const fileMatches = computed(() => {
  const m = mention.value
  if (!m || dismissed.value === m.query) return []
  return ranked(fileList.value, m.query, (f) => f, 30, (f) => f.slice(f.lastIndexOf('/') + 1))
})
watch(fileMatches, () => (fileSel.value = 0))
watch(
  () => agent.value?.input,
  () => nextTick(track),
)
watch(mention, async (m) => {
  if (!m) return void (dismissed.value = '')
  if (Date.now() - listedAt < 10_000) return
  listedAt = Date.now()
  fileList.value = await window.yagura.listFiles(agent.value.cwd)
})

function useFile() {
  const m = mention.value
  const file = fileMatches.value[fileSel.value]
  if (!m || !file) return
  const a = agent.value
  const head = `${a.input.slice(0, m.start)}@${file} `
  a.input = head + a.input.slice(caret.value).replace(/^ /, '')
  nextTick(() => {
    input.value?.setSelectionRange(head.length, head.length)
    track()
  })
}

const FALLBACK_MODELS: ModelInfo[] = [
  { value: 'default', displayName: 'Default (recommended)', description: '' },
  { value: 'opus', displayName: 'Opus', description: '' },
  { value: 'sonnet', displayName: 'Sonnet', description: '' },
  { value: 'haiku', displayName: 'Haiku', description: '' },
]
const claudeModels = computed(() => (agent.value?.models.length ? agent.value.models : state.models.length ? state.models : FALLBACK_MODELS))
/** Claude's models, then this machine's own. */
const models = computed(() => [...claudeModels.value, ...state.localModels])
const modelMenu = ref(false)
const modelSel = ref(0)
const currentModel = computed(() => {
  const a = agent.value
  const wanted = a.modelChoice ?? a.model ?? 'default'
  const i = models.value.findIndex((m) => m.value === wanted)
  return i >= 0 ? i : models.value.findIndex((m) => m.resolvedModel === wanted)
})
function openModels() {
  modelSel.value = Math.max(0, currentModel.value)
  modelMenu.value = true
  // Ollama may have been started, or a model added, since it was last asked.
  void api.agent({ cmd: 'local_models', id: '' })
  nextTick(() => input.value?.focus())
}
function pickModel(i: number) {
  modelMenu.value = false
  const m = models.value[i]
  if (m) setModel(agent.value, m.value)
}
const modelLabel = computed(() => modelName(models.value, currentModel.value, agent.value.model))

function grow() {
  const el = input.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 190) + 'px'
}
watch(() => agent.value?.input, () => nextTick(grow))

function submit() {
  const a = agent.value
  if (shellMode.value) {
    if (!a.input.trim()) return
    stick = true
    shellMode.value = false
    return runShell(a, a.input)
  }
  const m = a.input.trim().match(/^\/(model|mode)(?:\s+(.*))?$/)
  if (m) {
    a.input = ''
    const arg = (m[2] ?? '').trim()
    if (m[1] === 'model') arg ? setModel(a, arg) : openModels()
    else if (!arg || isPermissionMode(arg)) setMode(a, arg || undefined)
    return
  }
  stick = true
  sendMessage(a)
}

function useCompletion(run: boolean) {
  const c = completions.value[slashSel.value]
  if (!c) return
  const local = LOCAL.some((l) => l.name === c.name)
  // A session command that takes arguments is completed, not run, so they can be typed.
  if (!run || (!local && c.argumentHint)) agent.value.input = `/${c.name} `
  else {
    agent.value.input = `/${c.name}`
    submit()
  }
}

function onKey(e: KeyboardEvent) {
  const a = agent.value
  // Keys that belong to the input method (choosing kanji) are not ours.
  if (e.isComposing || e.keyCode === 229) return
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey
  if (modelMenu.value) {
    if (e.key === 'ArrowUp') modelSel.value = Math.max(0, modelSel.value - 1)
    else if (e.key === 'ArrowDown') modelSel.value = Math.min(models.value.length - 1, modelSel.value + 1)
    else if (e.key === 'Enter') pickModel(modelSel.value)
    else if (e.key === 'Escape') modelMenu.value = false
    else {
      // Typing goes to the message; the menu must not wait under it for the next Enter.
      if (e.key.length === 1) modelMenu.value = false
      return
    }
    return e.preventDefault()
  }
  if (fileMatches.value.length && plain) {
    if (e.key === 'ArrowUp') fileSel.value = Math.max(0, fileSel.value - 1)
    else if (e.key === 'ArrowDown') fileSel.value = Math.min(fileMatches.value.length - 1, fileSel.value + 1)
    else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) useFile()
    else if (e.key === 'Escape') dismissed.value = mention.value?.query ?? ''
    else return
    return e.preventDefault()
  }
  if (completions.value.length && plain) {
    if (e.key === 'ArrowUp') slashSel.value = Math.max(0, slashSel.value - 1)
    else if (e.key === 'ArrowDown') slashSel.value = Math.min(completions.value.length - 1, slashSel.value + 1)
    else if (e.key === 'Tab') useCompletion(false)
    else if (e.key === 'Enter' && !e.shiftKey) useCompletion(true)
    else if (e.key === 'Escape') a.input = ''
    else return
    return e.preventDefault()
  }
  // With nothing typed, the approval keys answer the open prompt.
  const now = Date.now()
  const settled = now - shownAt >= SETTLE_MS && now - typedAt >= SETTLE_MS
  if (!a.input && !a.attachments.length && !shellMode.value && pending.value && plain && settled) {
    const always = () => (armedAlways.value ? answer(a, true, true) : armAlways())
    const plan = pending.value.tool === 'ExitPlanMode'
    const act = {
      y: () => answer(a, true),
      a: plan || pending.value.always ? always : undefined,
      n: () => answer(a, false, false, plan ? 'Keep planning.' : undefined),
      e: startDeny,
    }[e.key]
    if (e.key !== 'a') armedAlways.value = false
    if (act) {
      e.preventDefault()
      return act()
    }
  }
  if (e.key.length === 1 && plain) typedAt = now
  // The guess at the next message, shown in the empty input: → (or Tab) takes it, to edit or send.
  if (suggested.value && !a.input && plain && !e.shiftKey && (e.key === 'ArrowRight' || e.key === 'Tab')) {
    e.preventDefault()
    a.input = suggested.value
    a.suggestion = null
    return
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
    e.preventDefault()
    submit()
  } else if (e.key === 'Escape' || (e.key === 'c' && e.ctrlKey && !a.input)) {
    // A command run with `!` is stopped first; Claude after.
    if (!stopShell(a)) interrupt(a)
  } else if (e.key === 'Tab' && e.shiftKey) {
    e.preventDefault()
    setMode(a)
  } else if (e.key === 'Backspace' && !a.input && shellMode.value) {
    // Out of the shell command, back to a message.
    e.preventDefault()
    shellMode.value = false
  } else if (e.key === 'Backspace' && !a.input && a.attachments.length) {
    a.attachments.pop()
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp)$/i

async function onPaste(e: ClipboardEvent) {
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'))
  if (!files.length) return
  e.preventDefault()
  for (const f of files) {
    const path = await api.saveImage(new Uint8Array(await f.arrayBuffer()), f.type.split('/')[1] ?? 'png')
    agent.value.attachments.push({ path, label: f.name && f.name !== 'image.png' ? f.name : 'Pasted image' })
  }
}

const dropping = ref(false)
function onDrop(e: DragEvent) {
  dropping.value = false
  for (const f of [...(e.dataTransfer?.files ?? [])]) {
    const path = api.pathOf(f)
    if (!path) continue
    if (IMAGE.test(path)) agent.value.attachments.push({ path, label: f.name })
    else agent.value.input += (agent.value.input && !agent.value.input.endsWith(' ') ? ' ' : '') + path
  }
  input.value?.focus()
}

// Asked for by name (a reply to something the folder's tools asked): the pane may be the focused one already.
watch(
  () => state.inputFocus,
  (f) => f?.id === props.pane.id && nextTick(() => input.value?.focus()),
)
watch(
  () => [props.focused, state.overlay] as const,
  ([focused, overlay]) => focused && !overlay && nextTick(() => mayTakeFocus() && input.value?.focus()),
)
onMounted(() => {
  if (props.focused) input.value?.focus()
  nextTick(toBottom)
  sized.observe(scroller.value!)
})

const busy = computed(() => !!agent.value && agent.value.asked && (isBusy(agent.value) || agent.value.phase === 'waiting'))
const ended = computed(() => agent.value?.phase === 'closed' || agent.value?.phase === 'error')

// The keys all live on the input: a click on a button that then goes away (a menu item,
// an approval) must not leave them answering nothing.
function refocus() {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body && !getSelection()?.toString() && mayTakeFocus()) input.value?.focus()
  })
}

// The chosen row of a menu stays in view as the arrows move it.
const composer = ref<HTMLElement>()
watch([slashSel, fileSel, modelSel, modelMenu], () => nextTick(() => composer.value?.querySelector('.menu .item.on')?.scrollIntoView({ block: 'nearest' })))
</script>

<template>
  <div v-if="agent" class="agent" :class="{ dropping }" @dragover.prevent="dropping = true" @dragleave="dropping = false" @drop.prevent="onDrop" @click="refocus">
    <div ref="scroller" class="scroll" @scroll="onScroll" @wheel.passive="onWheel" @click="onLink" @load.capture="onLoaded">
      <div v-if="!agent.entries.length" class="hello">
        <div class="lantern" :class="agent.phase" />
        <p v-if="agent.phase === 'starting'" class="state shimmer">Starting Claude Code…</p>
        <p v-else-if="agent.phase === 'error'" class="state err">Couldn't start</p>
        <p v-else class="state">Ready</p>
        <p class="where">{{ tilde(agent.cwd) }}</p>
        <p class="tips"><kbd>/</kbd> commands&emsp;<kbd>⌘V</kbd> paste image&emsp;<kbd>⇧Tab</kbd> permission mode</p>
      </div>

      <template v-for="b in blocks" :key="b.kind === 'group' ? b.key : b.index">
        <ToolGroup v-if="b.kind === 'group'" :items="b.items" :tools="b.tools" :cwd="agent.cwd" />
        <template v-else>
          <template v-for="e in [b.entry]" :key="b.index">
            <div v-if="e.kind === 'user'" class="user">
              <span class="mark">›</span>
              <div class="said">
                <div v-if="e.text" class="text selectable">{{ e.text }}</div>
                <div v-if="e.images.length" class="pics">
                  <button v-for="(p, n) in e.images" :key="p" class="pic" @click="showImage(p)">
                    <img :src="fileSrc(p)" alt="" />
                    <span v-if="e.notes[n]" class="tag">Selection {{ n + 1 }}</span>
                  </button>
                </div>
                <details v-for="(r, n) in e.reviews" :key="n" class="notes" open>
                  <summary>{{ r.split('\n')[0].replace(/[:：]$/, '') }}</summary>
                  <pre class="selectable">{{ r.split('\n').slice(2).join('\n') }}</pre>
                </details>
                <details v-if="e.notes.length" class="notes">
                  <summary>Selection details: {{ e.notes.length }} (sent along)</summary>
                  <pre class="selectable">{{ e.notes.join('\n') }}</pre>
                </details>
              </div>
            </div>
            <div v-else-if="e.kind === 'assistant' && !e.sub" class="said-by-agent md selectable" v-html="render(e.text)" />
            <div v-else-if="e.kind === 'assistant'" class="sub-text">↳ {{ e.text.split('\n').find((l) => l.trim()) }}</div>
            <div v-else-if="e.kind === 'thinking'" class="thinking">{{ e.text.split('\n').find((l) => l.trim()) }}</div>
            <SubagentCard v-else-if="isSubagent(e)" :tool="e" :cwd="agent.cwd" />
            <ToolRow v-else-if="e.kind === 'tool'" :tool="e" :cwd="agent.cwd" />
            <div v-else-if="e.kind === 'notice'" class="notice" :class="{ err: e.error }">{{ e.text }}</div>
            <div v-else-if="e.kind === 'shell'" class="shell" :class="{ err: !e.running && e.code !== 0 }">
              <div class="cmd">
                <span class="mark">!</span>
                <span class="selectable">{{ e.command }}</span>
                <span v-if="e.running" class="how"><i class="spinner" /> Running · Esc stops it</span>
                <span v-else class="how">{{ e.code === 0 ? 'Done' : e.code !== null ? `Exit ${e.code}` : e.signal ? 'Stopped' : "Couldn't run" }}{{ e.ms !== null ? ` · ${fmtDuration(e.ms / 1000)}` : '' }}</span>
              </div>
              <pre v-if="e.output" class="out selectable">{{ plainText(e.output).trimEnd() }}</pre>
            </div>
            <div v-else-if="e.kind === 'done'" class="done" :class="{ err: !e.ok && !e.stopped, stopped: e.stopped }">
              <span>{{ e.ok ? 'Done' : e.stopped ? 'Interrupted' : 'Failed' }}</span>
              <span>{{ plural(e.turns, 'turn') }}</span>
              <span>{{ fmtDuration(e.secs) }}</span>
              <span v-if="state.showCost">${{ e.cost.toFixed(2) }} API cost</span>
              <template v-for="c in [turnChanges(agent.entries, b.index)]" :key="'changes'">
                <button v-if="c" class="changed" title="Show what the agents edited (Changes)" @click="openDiff('agent')">
                  {{ plural(c.files, 'file') }} changed <b class="add">+{{ c.add }}</b> <b v-if="c.del" class="del">−{{ c.del }}</b> · Review
                </button>
              </template>
            </div>
          </template>
        </template>
      </template>

      <div v-if="agent.streaming" class="said-by-agent md selectable streaming" v-html="render(agent.streaming)" />

      <div v-if="working" class="working">
        <span class="cells" aria-hidden="true"><i v-for="k in 9" :key="k" :style="{ '--diagonal': ((k - 1) % 3) + Math.floor((k - 1) / 3) }" /></span>
        <div>
          <div><span class="shimmer">{{ working.verb }}</span><span v-if="working.detail" class="detail">{{ working.detail }}</span></div>
          <div class="sub">
            <span class="time">{{ working.elapsed }}</span>
            <span v-if="working.tools">{{ working.tools }} {{ working.tools === 1 ? 'tool' : 'tools' }}</span>
            <span v-if="working.quiet" class="quiet" title="Time since the agent last wrote to you">no message for {{ working.quiet }}</span>
            <span v-if="!agent.stopping"><kbd>Esc</kbd> to interrupt</span>
          </div>
        </div>
      </div>
    </div>

    <section v-if="pending" class="approval">
      <header>
        <span class="ask">{{ pending.tool === 'ExitPlanMode' ? 'Approve the plan?' : `Allow ${toolLabel(pending.tool)}?` }}</span>
        <span v-if="pendingFrom" class="from" :title="pendingFrom">from {{ pendingFrom }}</span>
        <span v-if="agent.pending.length > 1" class="count">1 / {{ agent.pending.length }}</span>
      </header>
      <div class="what">
        <p v-if="pending.reason" class="reason">{{ pending.reason }}</p>
        <template v-if="pending.tool === 'Bash'">
          <pre class="selectable cmd"><b>$</b> {{ pending.input.command }}</pre>
          <p v-if="pending.input.description" class="reason">{{ pending.input.description }}</p>
        </template>
        <template v-else-if="pending.tool === 'Edit'">
          <p class="file">{{ shortPath(String(pending.input.file_path ?? ''), agent.cwd, state.home) }}</p>
          <DiffView :before="String(pending.input.old_string ?? '')" :after="String(pending.input.new_string ?? '')" :limit="80" />
        </template>
        <template v-else-if="pending.tool === 'Write'">
          <p class="file">{{ shortPath(String(pending.input.file_path ?? ''), agent.cwd, state.home) }}</p>
          <DiffView :after="String(pending.input.content ?? '')" :limit="60" />
        </template>
        <div v-else-if="pending.tool === 'ExitPlanMode'" class="md selectable" v-html="render(String(pending.input.plan ?? ''))" />
        <pre v-else class="selectable">{{ JSON.stringify(pending.input, null, 2) }}</pre>
      </div>
      <footer v-if="!denying">
        <template v-if="pending.tool === 'ExitPlanMode'">
          <button class="btn primary" @click="answer(agent, true)"><kbd>y</kbd> Approve</button>
          <button class="btn" :class="{ armed: armedAlways }" title="Approve, then edit files without asking for the rest of this session" @click="answer(agent, true, true)">
            <kbd>a</kbd> {{ armedAlways ? 'Press a again to approve and accept edits' : 'Approve and accept edits' }}
          </button>
          <button class="btn" @click="answer(agent, false, false, 'Keep planning.')"><kbd>n</kbd> Keep planning</button>
          <button class="btn" @click="startDeny"><kbd>e</kbd> Keep planning, with feedback</button>
        </template>
        <template v-else>
          <button class="btn primary" @click="answer(agent, true)"><kbd>y</kbd> Allow</button>
          <button v-if="pending.always" class="btn always" :class="{ armed: armedAlways }" :title="`Always allow ${pending.always}`" @click="answer(agent, true, true)">
            <kbd>a</kbd> <template v-if="armedAlways">Press a again to always allow</template><template v-else>Always allow <span class="scope">{{ pending.always }}</span></template>
          </button>
          <button class="btn" @click="answer(agent, false)"><kbd>n</kbd> Deny</button>
          <button class="btn" @click="startDeny"><kbd>e</kbd> Deny with a reason</button>
        </template>
      </footer>
      <footer v-else>
        <input ref="reasonInput" v-model="reason" class="field" placeholder="Reason (Claude will see it)" @keydown.enter.prevent="!$event.isComposing && deny()" @keydown.esc.stop="cancelDeny" />
        <button class="btn primary" @click="deny">Deny</button>
        <button class="btn" @click="cancelDeny">Back</button>
      </footer>
    </section>

    <!-- Close to a usage limit, or over it: said where the next message is typed. -->
    <div v-if="limitShown" class="limit" :class="state.rateLimit!.status">{{ limitLine }}</div>

    <!-- The plan in hand: where the work is in its to-do list, kept in sight while scrolling. -->
    <section v-if="showTodos" class="todos" :class="{ open: todosOpen }">
      <button class="todo-head" :aria-expanded="todosOpen" @click="todosOpen = !todosOpen">
        <Icon name="chevron" :size="11" class="fold" />
        <span class="todo-count">{{ todoDone }}/{{ agent.todos.length }}</span>
        <span class="todo-now">{{ todoNow }}</span>
      </button>
      <ol v-if="todosOpen">
        <li v-for="(t, i) in agent.todos" :key="i" :class="t.status">
          <span class="box">{{ t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◐' : '○' }}</span>{{ t.status === 'in_progress' ? t.activeForm || t.content : t.content }}
        </li>
      </ol>
    </section>

    <button v-if="away" class="latest" :class="{ unseen }" title="Jump to the latest" @click="toLatest">
      <Icon name="down" :size="12" /><span v-if="unseen">New</span>
    </button>

    <div ref="composer" class="composer" :class="{ focus: focused, ended, shellmode: shellMode }">
      <div v-if="completions.length" class="menu" @mousedown.prevent>
        <button v-for="(c, i) in completions" :key="c.name" class="item" :class="{ on: i === slashSel }" @mousemove="slashSel = i" @click="useCompletion(true)">
          <span class="cmd-name">/{{ c.name }} <i>{{ c.argumentHint }}</i></span>
          <span class="desc">{{ c.description.split('\n')[0] }}</span>
        </button>
      </div>
      <div v-if="fileMatches.length" class="menu" @mousedown.prevent>
        <div class="menu-title">Files</div>
        <button v-for="(f, i) in fileMatches" :key="f" class="item" :class="{ on: i === fileSel }" @mousemove="fileSel = i" @click="useFile()">
          <span class="cmd-name">{{ f.slice(f.lastIndexOf('/') + 1) }}</span>
          <span class="desc">{{ f.slice(0, f.lastIndexOf('/') + 1) }}</span>
        </button>
      </div>
      <div v-if="modelMenu" class="menu" @mousedown.prevent>
        <div class="menu-title">Model</div>
        <template v-for="(m, i) in models" :key="m.value">
          <div v-if="i === claudeModels.length" class="menu-title">Local (Ollama)</div>
          <button class="item" :class="{ on: i === modelSel, off: !canSwitchTo(agent, m.value) }" @mousemove="modelSel = i" @click="pickModel(i)">
            <span class="cmd-name"><Icon v-if="i === currentModel" name="check" :size="12" class="tick" />{{ m.displayName }}</span>
            <span class="desc">{{ canSwitchTo(agent, m.value) ? m.description : 'In a new tab only' }}</span>
          </button>
        </template>
      </div>

      <div v-if="agent.attachments.length" class="attached">
        <figure v-for="(at, i) in agent.attachments" :key="at.path">
          <div v-if="at.kind === 'review'" class="shot words" :title="at.note"><Icon name="note" :size="13" />{{ at.note?.split('\n').slice(2).join('\n') }}</div>
          <button v-else class="shot" @click="showImage(at.path, at.label)"><img :src="fileSrc(at.path)" alt="" /></button>
          <figcaption>{{ at.label }}</figcaption>
          <button class="remove" title="Remove" @click="agent.attachments.splice(i, 1)"><Icon name="close" :size="9" /></button>
        </figure>
      </div>

      <div class="row" :class="{ shellmode: shellMode }">
        <span class="mark" :title="shellMode ? 'Runs as a shell command in this folder (Enter)' : undefined">{{ shellMode ? '!' : '›' }}</span>
        <textarea
          ref="input"
          v-model="agent.input"
          rows="1"
          class="selectable"
          :placeholder="shellMode ? 'Shell command, run in this folder (Enter runs it; Backspace goes back to a message)' : ended ? 'Session ended. Open a new tab to continue' : suggested ? `${suggested}   → to use` : agent.dormant ? 'Send a message to resume where you left off' : 'Message (paste or drop images, ! for a shell command)'"
          spellcheck="false"
          @keydown="onKey"
          @keyup="track"
          @click="track"
          @paste="onPaste"
          @input="grow"
        />
        <button v-if="busy" class="btn icon stop" :title="agent.stopping ? 'Stopping…' : 'Interrupt (Esc)'" :disabled="agent.stopping" @click="interrupt(agent)">
          <i v-if="agent.stopping" class="spinner" /><i v-else class="stop-glyph" />
        </button>
        <button v-else class="btn icon primary" :title="shellMode ? 'Run (Enter)' : 'Send (Enter)'" :disabled="shellMode ? !agent.input.trim() : ended || (!agent.input.trim() && !agent.attachments.length)" @click="submit"><Icon name="send" :size="13" /></button>
      </div>

      <div class="foot" @mousedown.prevent>
        <button class="chip" :title="`${PERMISSION_INFO[agent.permMode]?.desc ?? 'Permission mode'} (⇧Tab to switch)`" @click="setMode(agent)">Permissions <b>{{ permissionName(agent.permMode) }}</b></button>
        <button class="chip" title="Model (/model)" @click="modelMenu ? (modelMenu = false) : openModels()">Model <b>{{ modelLabel }}</b></button>
        <span v-if="subagents.length" class="count live" title="subagents working"><i class="spinner" /> {{ subagents.length }} {{ subagents.length === 1 ? 'subagent' : 'subagents' }}</span>
        <span v-if="agent.turns" class="count">{{ plural(agent.turns, 'turn') }}</span>
        <span v-if="state.showCost && agent.cost" class="count">${{ agent.cost.toFixed(2) }} API cost</span>
        <span class="grow" />
        <span class="hint"><kbd>Enter</kbd> {{ shellMode ? 'run' : 'send' }}&emsp;<kbd>⇧Enter</kbd> new line</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.agent {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.agent.dropping::after {
  content: 'Drop images here';
  position: absolute;
  inset: 8px;
  display: grid;
  place-items: center;
  border: 2px dashed var(--accent);
  border-radius: var(--radius);
  background: rgba(var(--ink-rgb), 0.82);
  color: var(--accent);
  font-weight: 700;
  pointer-events: none;
  z-index: 8;
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 14px 18px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.scroll > * {
  flex: none;
}

/* Back to the bottom: floats over the conversation's lower right corner while it is scrolled up. */
.agent {
  anchor-scope: --log;
}
.scroll {
  anchor-name: --log;
}
.latest {
  position: absolute;
  position-anchor: --log;
  bottom: calc(anchor(bottom) + 10px);
  right: calc(anchor(right) + 18px);
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  min-width: 26px;
  padding: 0 7px;
  justify-content: center;
  border-radius: 13px;
  border: 1px solid var(--line-strong);
  background: var(--lift);
  color: var(--dim);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
  font-size: 11px;
  cursor: pointer;
  transition: opacity 0.14s, translate 0.14s;
  @starting-style {
    opacity: 0;
    translate: 0 6px;
  }
}
.latest:hover {
  border-color: var(--accent-deep);
  color: var(--bright);
}
.latest.unseen {
  border-color: var(--accent);
  color: var(--accent);
  padding: 0 10px 0 8px;
}

/* nothing said yet */
.hello {
  margin: auto;
  display: grid;
  justify-items: center;
  gap: 4px;
  color: var(--dim);
  padding-bottom: 6vh;
}
.hello p {
  margin: 0;
}
.lantern {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 5px rgba(var(--accent-rgb), 0.12), 0 0 34px 8px rgba(var(--accent-rgb), 0.35);
  margin-bottom: 14px;
}
.lantern.starting {
  animation: pulse-star 1.4s ease-in-out infinite;
}
.lantern.error {
  background: var(--red);
  box-shadow: none;
}
.state {
  font-size: 15px;
  font-weight: 700;
  color: var(--bright);
}
.state.err {
  color: var(--red);
}
.where {
  font-family: var(--mono);
  font-size: 12px;
}
.tips {
  margin-top: 14px !important;
  font-size: 12px;
  color: var(--faint);
}

.user {
  display: flex;
  gap: 8px;
  margin-top: 14px;
  padding: 8px 12px 8px 10px;
  border-radius: var(--radius);
  background: var(--raised);
  border: 1px solid var(--line);
}
.user:first-child {
  margin-top: 0;
}
.mark {
  flex: none;
  color: var(--accent);
  font-weight: 700;
  font-family: var(--mono);
}
.said {
  min-width: 0;
  flex: 1;
}
.text {
  color: var(--bright);
  white-space: pre-wrap;
  word-break: break-word;
}
.pics {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}
.pic {
  position: relative;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--ink);
}
.pic:hover {
  border-color: var(--accent);
}
.pic img {
  display: block;
  max-height: 120px;
  max-width: 260px;
}
.tag {
  position: absolute;
  left: 4px;
  top: 4px;
  font-size: 10.5px;
  padding: 0 5px;
  border-radius: var(--radius);
  background: rgba(var(--ink-rgb), 0.8);
  color: var(--accent);
}
.notes {
  margin-top: 6px;
  font-size: 12px;
  color: var(--faint);
}
.notes summary {
  cursor: pointer;
}
.notes pre {
  margin: 4px 0 0;
  white-space: pre-wrap;
  word-break: break-all;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--dim);
}

.said-by-agent {
  margin: 8px 0 4px;
  padding-left: 16px;
  position: relative;
}
.said-by-agent::before {
  content: '';
  position: absolute;
  left: 3px;
  top: 0.62em;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text);
}
.streaming::before {
  background: var(--blue);
  box-shadow: 0 0 8px var(--blue);
}
.sub-text,
.thinking {
  margin-left: 16px;
  color: var(--faint);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.thinking {
  font-style: italic;
}
.thinking::before {
  content: '✻ ';
}
.shell {
  margin: 10px 0 2px 16px;
  font-family: var(--mono);
  font-size: 12px;
}
.shell .cmd {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.shell .how {
  margin-left: auto;
  color: var(--faint);
  font-size: 11px;
  white-space: nowrap;
}
.shell.err .how {
  color: var(--red);
}
.shell .out {
  margin: 4px 0 0;
  padding: 6px 10px;
  max-height: 280px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--dim);
  background: var(--raised);
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
/* A shell command, not a message: the whole box says so. */
.composer.shellmode {
  border-color: var(--warn);
  background: color-mix(in srgb, var(--warn) 9%, var(--ink));
}
.composer.shellmode.focus:focus-within {
  border-color: var(--warn);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 16%, transparent);
}
.row.shellmode .mark {
  color: var(--warn);
}
.notice {
  margin-left: 16px;
  color: var(--dim);
  font-size: 12px;
}
.notice.err {
  color: var(--red);
}
.done {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 6px 0 2px 16px;
  color: var(--faint);
  font-size: 11.5px;
  font-family: var(--mono);
}
.done::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--line);
}
.done span + span::before {
  content: '·';
  margin-right: 10px;
}
.done.err {
  color: var(--red);
}
.done.stopped {
  color: var(--dim);
}
.done .changed {
  font: inherit;
  color: var(--dim);
  padding: 0 4px;
  border-radius: var(--radius);
}
.done .changed:hover {
  color: var(--bright);
  background: rgba(var(--wash-rgb), 0.06);
}
.done span + .changed::before {
  content: '·';
  margin-right: 10px;
  color: var(--faint);
}
.changed .add {
  color: var(--green);
  font-weight: 400;
}
.changed .del {
  color: var(--red);
  font-weight: 400;
}

.working {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 6px 0;
}
/* A 3×3 of cells lit by a ripple running corner to corner, one diagonal after the next. */
.cells {
  flex: none;
  display: grid;
  grid-template-columns: repeat(3, 4px);
  gap: 2px;
  place-content: center;
  width: 20px;
  height: 20px;
}
.cells i {
  width: 4px;
  height: 4px;
  border-radius: 1px;
  background: var(--accent);
  /* Negative, so every cell is already under way when the line appears. */
  animation: cell 1.4s ease-in-out calc(var(--diagonal) * 0.12s - 1.4s) infinite;
}
@keyframes cell {
  0%,
  100% {
    opacity: 0.2;
    scale: 0.6;
  }
  30% {
    opacity: 1;
    scale: 1;
  }
}
.working .detail {
  margin-left: 10px;
  color: var(--faint);
  font-family: var(--mono);
  font-size: 12px;
}
.working .sub {
  display: flex;
  gap: 12px;
  color: var(--faint);
  font-size: 11.5px;
  margin-top: 1px;
}
.working .quiet {
  color: var(--warn);
}
.working .time {
  font-family: var(--mono);
  color: var(--text);
}

/* approval */
.approval {
  flex: none;
  margin: 0 12px 8px;
  border: 1px solid var(--warn);
  border-radius: var(--radius);
  background: var(--raised);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 12%, transparent), 0 12px 30px rgba(0, 0, 0, 0.4);
  animation: rise 0.18s ease-out;
  max-height: 62%;
  display: flex;
  flex-direction: column;
}
.approval header {
  display: flex;
  justify-content: space-between;
  padding: 6px 12px;
  background: var(--warn);
  color: var(--on-accent);
  font-weight: 700;
  border-radius: var(--radius) var(--radius) 0 0;
}
.approval .from {
  flex: 1;
  min-width: 0;
  margin: 0 12px;
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.approval .what {
  padding: 10px 12px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.approval p {
  margin: 0;
}
.reason {
  color: var(--dim);
  font-size: 12px;
}
.file {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--dim);
}
.approval pre {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--radius);
  background: var(--ink);
  border: 1px solid var(--line);
  font-family: var(--mono);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
}
.approval pre b {
  color: var(--warn);
}
.approval footer {
  display: flex;
  gap: 8px;
  padding: 8px 12px 10px;
  flex-wrap: wrap;
}
.approval footer kbd {
  background: rgba(0, 0, 0, 0.18);
  border-color: rgba(0, 0, 0, 0.25);
  color: inherit;
}
.approval footer .always {
  max-width: 100%;
  min-width: 0;
}
.approval footer .scope {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--faint);
}
.approval footer .btn.armed {
  border-color: var(--warn);
  color: var(--warn);
}

/* usage limit */
.limit {
  flex: none;
  margin: 0 12px 6px;
  padding: 5px 10px;
  border: 1px solid color-mix(in srgb, var(--warn) 50%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
  color: var(--warn);
  font-size: 12.5px;
}
.limit.rejected {
  border-color: color-mix(in srgb, var(--red) 55%, transparent);
  background: color-mix(in srgb, var(--red) 12%, transparent);
  color: var(--red);
}

/* to-dos */
.todos {
  flex: none;
  margin: 0 12px 6px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--raised);
  font-size: 12.5px;
}
.todo-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 5px 10px;
  color: var(--dim);
  text-align: left;
  min-width: 0;
}
.todo-head .fold {
  flex: none;
  rotate: -90deg;
  transition: rotate 0.15s;
}
.todos.open .todo-head .fold {
  rotate: 0deg;
}
.todo-count {
  flex: none;
  font-family: var(--mono);
  color: var(--accent);
}
.todo-now {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--text);
}
.todos ol {
  list-style: none;
  margin: 0;
  padding: 0 10px 7px 29px;
  display: grid;
  gap: 2px;
  max-height: 30vh;
  overflow: auto;
}
.todos li {
  display: flex;
  gap: 8px;
  color: var(--dim);
}
.todos .box {
  flex: none;
  width: 12px;
  font-family: var(--mono);
  text-align: center;
}
.todos li.completed {
  color: var(--faint);
  text-decoration: line-through;
}
.todos li.completed .box {
  color: var(--green);
  text-decoration: none;
}
.todos li.in_progress {
  color: var(--bright);
}
.todos li.in_progress .box {
  color: var(--accent);
}

/* composer */
.composer {
  position: relative;
  flex: none;
  margin: 0 12px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--ink);
  transition: border-color 0.15s, box-shadow 0.15s;
}
.composer.focus:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-wash);
}
.row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 9px 9px 4px 12px;
}
.row .mark {
  line-height: 22px;
}
textarea {
  flex: 1;
  min-width: 0;
  resize: none;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--bright);
  line-height: 22px;
  padding: 0;
  max-height: 190px;
}
textarea::placeholder {
  color: var(--faint);
}
/* The send button's counterpart while the agent works: as solid, in the text's colour rather than the
   accent (stopping is not sending, and not an error either), with a filled square. */
.stop {
  border-color: var(--text);
  background: var(--text);
  color: var(--ink);
}
.stop:hover:not(:disabled) {
  border-color: var(--bright);
  background: var(--bright);
  color: var(--ink);
}
.stop:disabled {
  border-color: var(--line-strong);
  background: var(--lift);
  color: var(--dim);
}
.stop-glyph {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background: currentColor;
}
.foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px 7px 10px;
  font-size: 11.5px;
  color: var(--faint);
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.chip {
  padding: 0 7px;
  border-radius: var(--radius);
  line-height: 20px;
  color: var(--faint);
}
.chip b {
  color: var(--dim);
  font-weight: 500;
  font-family: var(--mono);
}
.chip:hover {
  background: var(--lift);
}
.chip:hover b {
  color: var(--accent);
}
.grow {
  flex: 1;
}
.foot .count {
  font-family: var(--mono);
}
.foot .count.live {
  color: var(--blue);
}
.attached {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 12px 2px;
}
figure {
  position: relative;
  margin: 0;
  width: 132px;
}
.shot {
  display: grid;
  place-items: center;
  width: 132px;
  height: 84px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  overflow: hidden;
  /* a checker, so pictures with clear areas read as pictures */
  background: repeating-conic-gradient(var(--lift) 0% 25%, var(--ground) 0% 50%) 50% / 14px 14px;
}
.shot.words {
  display: block;
  padding: 5px 7px;
  background: var(--raised);
  border-left: 2px solid var(--warn);
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--dim);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-align: left;
}
.shot.words svg {
  float: right;
  color: var(--warn);
  margin: 1px 0 2px 4px;
}
.shot:hover {
  border-color: var(--accent);
}
.shot img {
  max-width: 100%;
  max-height: 100%;
  display: block;
}
figcaption {
  font-size: 11px;
  color: var(--dim);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.remove {
  position: absolute;
  right: -6px;
  top: -6px;
  width: 17px;
  height: 17px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--lift);
  border: 1px solid var(--line-strong);
  color: var(--dim);
}
.remove:hover {
  background: var(--red);
  border-color: var(--red);
  color: var(--on-accent);
}

.menu {
  position: absolute;
  left: -1px;
  right: -1px;
  bottom: calc(100% + 6px);
  max-height: 320px;
  overflow-y: auto;
  padding: 5px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  box-shadow: 0 -10px 34px rgba(0, 0, 0, 0.5);
  z-index: 10;
  animation: rise 0.14s ease-out;
}
.menu-title {
  padding: 3px 9px 5px;
  color: var(--faint);
  font-size: 11px;
  letter-spacing: 0.12em;
}
.item {
  display: flex;
  align-items: baseline;
  gap: 14px;
  width: 100%;
  text-align: left;
  padding: 4px 9px;
  border-radius: var(--radius);
  min-width: 0;
}
.item.on {
  background: var(--lift);
  box-shadow: inset 2px 0 0 var(--accent);
}
.cmd-name {
  flex: none;
  color: var(--text);
  font-family: var(--mono);
  font-size: 12.5px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.item.on .cmd-name {
  color: var(--bright);
}
.item.off .cmd-name {
  color: var(--faint);
}
.cmd-name i {
  font-style: normal;
  color: var(--faint);
}
.tick {
  color: var(--green);
}
.desc {
  color: var(--faint);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
</style>
