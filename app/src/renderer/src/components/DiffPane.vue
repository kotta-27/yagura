<script setup lang="ts">
// The changes of a space as one stream of files and hunks, read side by side or stacked.
// Any line takes a comment; the comments go to an agent's input together, as a review.
import { computed, h, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import type { FunctionalComponent } from 'vue'
import Icon from './Icon.vue'
import { hiddenBefore, leadOf, parsePatch, pieces, rowsOf } from '../diff'
import { piecesOf, tokenize } from '../highlight'
import type { Tok } from '../highlight'
import type { DiffLine, FileDiff, Hunk, Row } from '../diff'
import { attachReview, baselinesNear, mayTakeFocus, onScreen, state } from '../store'
import type { DiffScope, Pane, ReviewComment } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const api = window.yagura

const SCOPES: { id: DiffScope; name: string; hint: string }[] = [
  { id: 'work', name: 'Uncommitted', hint: 'Changes since HEAD, plus new files' },
  { id: 'last', name: 'Last commit', hint: 'What the last commit changed' },
  { id: 'pr', name: 'Pull request', hint: 'What a pull request from this branch would show: its commits since it left the remote default branch' },
  { id: 'agent', name: 'Agent edits', hint: "Files this space's agents changed with Edit / Write (works without git)" },
]
/** Files longer than this start folded, so one generated file does not bury the rest. */
const BIG = 800

const root = ref<HTMLElement>()
const stream = ref<HTMLElement>()
// Not made deeply reactive: a patch is replaced whole, and its lines are the keys of the maps below.
const files = shallowRef<FileDiff[]>([])
const info = reactive({ repo: true, root: props.pane.cwd, note: '', loaded: false, busy: false })
const width = ref(900)
const folded = reactive(new Set<string>())
const unfolded = reactive(new Set<string>())
const current = ref(0)
const activeFile = ref('')

const scope = computed(() => props.pane.scope ?? 'work')
const comments = computed(() => (props.pane.comments ??= []))
const split = computed(() => props.pane.split ?? width.value >= 880)
const showList = computed(() => width.value >= 640 && files.value.length > 1)

// ── loading ─────────────────────────────────────────────────

// Rows and changed spans are worked out once per patch, not on every render.
const rowsByHunk = new WeakMap<Hunk, { split: Row[]; stacked: Row[] }>()
const markByLine = new WeakMap<DiffLine, [number, number]>()
let lastPatch: string | null = null
let cost = 0
let timer: ReturnType<typeof setTimeout> | undefined
let nudge: ReturnType<typeof setTimeout> | undefined
/** Asked to look again while a look was under way. */
let again = false
/** Until the pane has looked once: only then does it choose what to show by itself. */
let fresh = true

function take(patch: string) {
  const parsed = parsePatch(patch)
  for (const f of parsed) {
    for (const hunk of f.hunks) {
      const paired = rowsOf(hunk)
      for (const r of paired) {
        if (!r.mark || !r.left || !r.right) continue
        markByLine.set(r.left, [r.mark.from, r.mark.leftTo])
        markByLine.set(r.right, [r.mark.from, r.mark.rightTo])
      }
      const stacked = hunk.lines.map((l) => ({ left: l.type === 'add' ? null : l, right: l.type === 'del' ? null : l }))
      rowsByHunk.set(hunk, { split: paired, stacked })
    }
  }
  files.value = parsed
  current.value = Math.min(current.value, Math.max(0, hunkCount.value - 1))
  void colour(parsed)
}

// ── colours ─────────────────────────────────────────────────

// Each line's colours, filled in file by file after the patch is shown (until then, lines are in the text's colour).
const colours = new WeakMap<DiffLine, Tok[]>()
/** Bumped as a file's colours come in, so the lines are drawn again. */
const painted = ref(0)
let colouring = 0

/**
 * Colours the files of a patch. Each hunk's two sides are read as runs of lines (the old side: its
 * unchanged and deleted lines; the new: unchanged and added), so what spans lines comes out right.
 * Files folded for their size are left plain. A newer patch stops the run.
 */
async function colour(list: FileDiff[]) {
  const run = ++colouring
  for (const f of list) {
    if (f.binary || sizeOf(f) > BIG) continue
    let any = false
    for (const x of f.hunks) {
      const olds = x.lines.filter((l) => l.type !== 'add')
      const news = x.lines.filter((l) => l.type !== 'del')
      const [a, b] = await Promise.all([tokenize(f.path, olds.map((l) => l.text)), tokenize(f.path, news.map((l) => l.text))])
      if (run !== colouring) return
      if (!a || !b) break
      const keep = (l: DiffLine, toks: Tok[] | undefined) => {
        // Only colours that spell the line exactly (they always should).
        if (toks && toks.map((t) => t.text).join('') === l.text) colours.set(l, toks)
      }
      olds.forEach((l, i) => l.type === 'del' && keep(l, a[i]))
      news.forEach((l, i) => keep(l, b[i]))
      any = true
    }
    if (any) painted.value++
  }
}

async function load() {
  if (info.busy) return void (again = true)
  info.busy = true
  const asked = scope.value
  const started = performance.now()
  try {
    const r = asked === 'agent' ? await api.diffFiles(props.pane.cwd, baselinesNear(props.pane.id)) : await api.diffGit(props.pane.cwd, asked)
    if (asked !== scope.value) return
    // A folder without git has nothing to show here, but what agents edited can still be compared.
    if (asked === 'work' && !r.repo && fresh) {
      fresh = false
      info.repo = false
      props.pane.scope = 'agent'
      return
    }
    fresh = false
    if (asked !== 'agent') {
      info.repo = r.repo
      info.root = r.root
    }
    info.note = r.note
    if (r.patch !== lastPatch) {
      lastPatch = r.patch
      take(r.patch)
    }
    info.loaded = true
  } finally {
    cost = performance.now() - started
    info.busy = false
    if (again) {
      again = false
      void load()
    }
  }
}

const visible = computed(() => onScreen(props.pane.id))

/** Looks again every few seconds while shown; slower when the repository is slow to answer. */
function watchFiles() {
  clearTimeout(timer)
  timer = setTimeout(
    async () => {
      if (visible.value && document.visibilityState === 'visible' && !draft.value) await load()
      watchFiles()
    },
    Math.max(2500, cost * 12),
  )
}

watch(scope, () => {
  // A comment being written would stay open out of sight, and hold the refreshing back.
  if (draft.value) keep()
  lastPatch = null
  files.value = []
  info.loaded = false
  info.note = ''
  current.value = 0
  void load()
})
watch(visible, (v) => v && void load())
watch(
  () => state.fileTick,
  () => {
    clearTimeout(nudge)
    nudge = setTimeout(() => visible.value && !draft.value && void load(), 250)
  },
)

let sizes: ResizeObserver | undefined
onMounted(() => {
  sizes = new ResizeObserver(([e]) => (width.value = e.contentRect.width))
  if (root.value) sizes.observe(root.value)
  void load()
  watchFiles()
})
onUnmounted(() => {
  sizes?.disconnect()
  clearTimeout(timer)
  clearTimeout(nudge)
})

// ── the stream ──────────────────────────────────────────────

const totals = computed(() => files.value.reduce((t, f) => ({ add: t.add + f.add, del: t.del + f.del }), { add: 0, del: 0 }))
const hunkStart = computed(() => {
  let n = 0
  return files.value.map((f) => {
    const at = n
    n += f.hunks.length
    return at
  })
})
const hunkCount = computed(() => files.value.reduce((n, f) => n + f.hunks.length, 0))

const sizeOf = (f: FileDiff) => f.hunks.reduce((n, x) => n + x.lines.length, 0)
const isOpen = (f: FileDiff) => !folded.has(f.path) && (sizeOf(f) <= BIG || unfolded.has(f.path))
function toggle(f: FileDiff) {
  if (draft.value?.file === f.path && isOpen(f)) keep()
  if (isOpen(f)) {
    folded.add(f.path)
    unfolded.delete(f.path)
  } else {
    folded.delete(f.path)
    unfolded.add(f.path)
  }
}

const rows = (hunk: Hunk): Row[] => rowsByHunk.get(hunk)?.[split.value ? 'split' : 'stacked'] ?? []
/** What a hunk's bar says: the unchanged lines left out above it, else where it starts. */
function gapText(f: FileDiff, i: number): string {
  const n = hiddenBefore(f.hunks, i)
  if (n) return `⋯ ${n} unchanged ${n === 1 ? 'line' : 'lines'}`
  const first = f.hunks[i].lines[0]
  return `Line ${first?.new ?? first?.old ?? 1}`
}
const STATUS = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }
const nameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1)
const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/') + 1)

/**
 * The text of a line, with the part that differs from its counterpart marked. Wrapped, the rest
 * hangs deeper than the line's own indent, so it never reads as a line of its own.
 */
const Code: FunctionalComponent<{ line: DiffLine; paint: number }> = ({ line }) => {
  const m = markByLine.get(line)
  const attrs = { class: 'code', style: { '--lead': `${leadOf(line.text)}ch` } }
  const toks = colours.get(line)
  if (toks) {
    const style = (t: Tok) => ({ color: t.color, fontStyle: t.italic ? 'italic' : undefined, fontWeight: t.bold ? 600 : undefined })
    return h('span', attrs, piecesOf(toks, m?.[0] ?? 0, m?.[1] ?? 0).map((p) => h(p.mark ? 'mark' : 'span', { style: style(p) }, p.text)))
  }
  if (!m) return h('span', attrs, line.text)
  const [before, changed, after] = pieces(line.text, m[0], m[1])
  return h('span', attrs, [before, h('mark', changed), after])
}
Code.props = ['line', 'paint']

function absOf(f: FileDiff): string | null {
  if (scope.value !== 'agent') return `${info.root}/${f.path}`
  return baselinesNear(props.pane.id).find((b) => b.path === `${props.pane.cwd}/${f.path}` || b.path === `/${f.path}`)?.path ?? null
}

function showFile(path: string) {
  const i = files.value.findIndex((x) => x.path === path)
  if (i < 0) return
  activeFile.value = path
  // The hunk keys go on from here, not from where they were before.
  current.value = hunkStart.value[i] ?? current.value
  stream.value?.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'start' })
}

// The list follows the file being read.
watch(activeFile, () => root.value?.querySelector('.entry.on')?.scrollIntoView({ block: 'nearest' }), { flush: 'post' })

/** Goes to another hunk, unfolding its file when it is folded. */
async function step(by: number) {
  if (!hunkCount.value) return
  current.value = Math.min(hunkCount.value - 1, Math.max(0, current.value + by))
  const fi = hunkStart.value.findLastIndex((at) => at <= current.value)
  const f = files.value[fi]
  if (f && !isOpen(f)) toggle(f)
  await nextTick()
  stream.value?.querySelector<HTMLElement>(`[data-h="${current.value}"]`)?.scrollIntoView({ block: 'start' })
}

function stepFile(by: number) {
  const at = files.value.findIndex((f) => f.path === activeFile.value)
  const next = files.value[Math.min(files.value.length - 1, Math.max(0, (at < 0 ? 0 : at) + by))]
  if (!next) return
  showFile(next.path)
}

let frame = 0
function onScroll() {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => {
    const el = stream.value
    if (!el) return
    let found = ''
    for (const s of el.querySelectorAll<HTMLElement>('section.file')) {
      if (s.offsetTop > el.scrollTop + 6) break
      found = s.dataset.file ?? ''
    }
    activeFile.value = found || files.value[0]?.path || ''
  })
}

// ── comments ────────────────────────────────────────────────

const draft = ref<{ key: string; file: string; side: 'old' | 'new'; line: number; code: string; text: string; id: number | null } | null>(null)
const draftInput = ref<HTMLTextAreaElement[]>([])

const sideOf = (l: DiffLine) => (l.type === 'del' ? 'old' : 'new') as 'old' | 'new'
const numberOf = (l: DiffLine) => (l.type === 'del' ? l.old : l.new) ?? 0
const keyOf = (file: string, l: DiffLine) => `${file}|${sideOf(l)}|${numberOf(l)}`
/** The lines of a row that can carry comments: one for a stacked or unchanged row, two for a changed pair. */
const keysOf = (file: string, r: Row) => [...new Set([r.left, r.right].filter((l): l is DiffLine => !!l).map((l) => keyOf(file, l)))]

const byLine = computed(() => {
  const map = new Map<string, ReviewComment[]>()
  for (const c of comments.value) {
    const k = `${c.file}|${c.side}|${c.line}`
    map.set(k, [...(map.get(k) ?? []), c])
  }
  return map
})
/** Comments whose line the diff no longer has (the file changed since they were written). */
const adrift = computed(() => {
  const here = new Set<string>()
  for (const f of files.value) for (const x of f.hunks) for (const l of x.lines) here.add(keyOf(f.path, l))
  return comments.value.filter((c) => !here.has(`${c.file}|${c.side}|${c.line}`))
})

async function write(file: string, l: DiffLine, existing?: ReviewComment) {
  // Going on to another line keeps what was being written; Esc is the way to drop it.
  if (draft.value?.text.trim()) keep()
  draft.value = { key: keyOf(file, l), file, side: sideOf(l), line: numberOf(l), code: l.text, text: existing?.text ?? '', id: existing?.id ?? null }
  await nextTick()
  draftInput.value[0]?.focus()
}
async function rewrite(c: ReviewComment) {
  if (draft.value?.id === c.id) return
  if (draft.value?.text.trim()) keep()
  draft.value = { key: `${c.file}|${c.side}|${c.line}`, file: c.file, side: c.side, line: c.line, code: c.code, text: c.text, id: c.id }
  await nextTick()
  draftInput.value[0]?.focus()
}
function keep() {
  const d = draft.value
  if (!d) return
  const text = d.text.trim()
  const list = comments.value
  const at = list.findIndex((c) => c.id === d.id)
  if (!text) {
    if (at >= 0) list.splice(at, 1)
  } else if (at >= 0) list[at].text = text
  else list.push({ id: state.seq++, file: d.file, side: d.side, line: d.line, code: d.code, text })
  draft.value = null
  root.value?.focus()
}
function drop(c: ReviewComment) {
  const at = comments.value.indexOf(c)
  if (at >= 0) comments.value.splice(at, 1)
}
function onDraftKey(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    keep()
    if (e.metaKey) send()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    draft.value = null
    root.value?.focus()
  }
}
// "Delete all" asks for a second click: it sits next to "Send to agent" and can't be undone.
const arming = ref(false)
let disarm: ReturnType<typeof setTimeout> | undefined
function clearAll() {
  clearTimeout(disarm)
  if (!arming.value) {
    arming.value = true
    disarm = setTimeout(() => (arming.value = false), 3000)
    return
  }
  arming.value = false
  props.pane.comments = []
}

function send() {
  if (!comments.value.length) return
  // In the order of the diff, whatever order they were written in.
  const order = new Map(files.value.map((f, i) => [f.path, i]))
  const sorted = [...comments.value].sort((a, b) => (order.get(a.file) ?? 1e9) - (order.get(b.file) ?? 1e9) || a.line - b.line)
  attachReview(props.pane.id, sorted)
  props.pane.comments = []
}

// ── keys ────────────────────────────────────────────────────

function onKey(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) {
    if (e.key === 'Enter' && e.metaKey && !e.isComposing) send()
    return
  }
  // The file header is a button of its own.
  if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).matches('.file > header')) return
  const act: Record<string, () => void> = {
    j: () => void step(1),
    n: () => void step(1),
    k: () => void step(-1),
    p: () => void step(-1),
    ']': () => stepFile(1),
    '[': () => stepFile(-1),
    s: () => (props.pane.split = !split.value),
    r: () => void load(),
    c: () => {
      const fi = hunkStart.value.findLastIndex((at) => at <= current.value)
      const f = files.value[fi]
      const hunk = f?.hunks[current.value - hunkStart.value[fi]]
      const line = hunk?.lines.find((l) => l.type !== 'ctx') ?? hunk?.lines[0]
      if (f && line) void write(f.path, line)
    },
  }
  const run = act[e.key]
  if (!run) return
  e.preventDefault()
  run()
}

watch(
  () => [props.focused, state.overlay] as const,
  ([focused, overlay]) => focused && !overlay && !draft.value && nextTick(() => mayTakeFocus() && root.value?.focus()),
  { immediate: true, flush: 'post' },
)
</script>

<template>
  <div ref="root" class="diff" tabindex="-1" @keydown="onKey">
    <div class="bar">
      <div class="scopes">
        <button v-for="s in SCOPES" :key="s.id" class="scope" :class="{ on: scope === s.id }" :title="s.hint" @click="pane.scope = s.id">{{ s.name }}</button>
      </div>
      <span class="grow" />
      <span v-if="files.length" class="totals">
        {{ files.length }} {{ files.length === 1 ? 'file' : 'files' }} <b class="add">+{{ totals.add }}</b> <b class="del">−{{ totals.del }}</b>
      </span>
      <button class="btn ghost small" :title="split ? 'Unified view (s)' : 'Side-by-side view (s)'" @click="pane.split = !split">
        <Icon :name="split ? 'splitCol' : 'splitRow'" :size="12" /><template v-if="width >= 640"> {{ split ? 'Unified' : 'Side by side' }}</template>
      </button>
      <button class="btn ghost small icon" title="Refresh (r)" aria-label="Refresh" @click="load()"><i v-if="info.busy" class="spinner" /><Icon v-else name="reload" :size="12" /></button>
    </div>
    <p v-if="info.note" class="about">{{ info.note }}</p>

    <div class="cols">
      <nav v-if="showList" class="list">
        <button v-for="f in files" :key="f.path" class="entry" :class="{ on: f.path === activeFile }" :title="f.path" @click="showFile(f.path)">
          <span class="status" :class="f.status">{{ STATUS[f.status] }}</span>
          <span class="path"
            ><span class="name">{{ nameOf(f.path) }}</span
            ><span class="dir">{{ dirOf(f.path) }}</span></span
          >
          <span class="count"><b v-if="f.add" class="add">+{{ f.add }}</b><b v-if="f.del" class="del">−{{ f.del }}</b></span>
        </button>
      </nav>

      <div ref="stream" class="stream selectable" @scroll.passive="onScroll">
        <div v-if="!info.loaded" class="blank"><i class="spinner" /> Loading diff…</div>
        <div v-else-if="scope !== 'agent' && !info.repo" class="blank">
          <p>Not a git repository</p>
          <p class="hint">Files edited by an agent can still be compared with their earlier version</p>
          <button class="btn primary" @click="pane.scope = 'agent'">Show agent edits</button>
        </div>
        <div v-else-if="!files.length" class="blank">
          <template v-if="scope === 'agent'">
            <p>No agent in this space has edited files yet</p>
            <p class="hint">Only edits made with Edit / Write show here. Changes made through Bash {{ info.repo ? 'show under Uncommitted' : "aren't tracked (with git, they show under Uncommitted)" }}</p>
          </template>
          <p v-else>{{ scope === 'work' ? 'No changes' : (info.note || 'Nothing to show') }}</p>
        </div>

        <div v-if="info.loaded && adrift.length" class="adrift">
          <p>Comments on lines no longer in the diff</p>
          <div v-for="c in adrift" :key="c.id" class="note">
            <span class="where">{{ c.file }}:{{ c.line }}</span>
            <span class="text">{{ c.text }}</span>
            <button class="btn ghost small" @click="drop(c)">Delete</button>
          </div>
        </div>

        <section v-for="(f, fi) in files" :key="f.path" class="file" :data-file="f.path">
          <header tabindex="0" role="button" :aria-expanded="isOpen(f)" @click="toggle(f)" @keydown.enter.space.self.prevent="toggle(f)">
            <Icon name="chevron" :size="12" class="fold" :class="{ shut: !isOpen(f) }" />
            <span class="status" :class="f.status">{{ STATUS[f.status] }}</span>
            <span class="path"
              ><span class="dir"><template v-if="f.oldPath">{{ f.oldPath }} → </template>{{ dirOf(f.path) }}</span><span class="name">{{ nameOf(f.path) }}</span></span
            >
            <span v-if="f.add || f.del" class="count"><b class="add">+{{ f.add }}</b> <b class="del">−{{ f.del }}</b></span>
            <span class="grow" />
            <button v-if="absOf(f) && f.status !== 'deleted'" class="btn ghost small icon" title="Open file" aria-label="Open file" @click.stop="api.openPath(absOf(f)!)"><Icon name="external" :size="11" /></button>
          </header>

          <template v-if="isOpen(f)">
            <p v-if="f.binary" class="plain">Binary or too large (contents not shown)</p>
            <p v-else-if="!f.hunks.length" class="plain">{{ f.status === 'renamed' ? 'Renamed only' : 'No content changes (mode change or empty file)' }}</p>
            <div v-for="(x, xi) in f.hunks" :key="xi" class="hunk" :class="{ on: hunkStart[fi] + xi === current }" :data-h="hunkStart[fi] + xi" @mousedown="current = hunkStart[fi] + xi">
              <div class="range" :title="x.range">
                <span class="gap">{{ gapText(f, xi) }}</span><span v-if="x.context" class="context">{{ x.context }}</span>
              </div>
              <template v-for="(r, ri) in rows(x)" :key="ri">
                <div v-if="split" class="row two">
                  <template v-if="r.left">
                    <span class="no" :class="r.left.type">{{ r.left.old }}</span>
                    <div class="cell" :class="r.left.type">
                      <button class="plus" title="Comment on this line" aria-label="Comment on this line" @click="write(f.path, r.left)">+</button><Code :line="r.left" :paint="painted" />
                    </div>
                  </template>
                  <template v-else><span class="no none" /><div class="cell none" /></template>
                  <template v-if="r.right">
                    <span class="no" :class="r.right.type">{{ r.right.new }}</span>
                    <div class="cell" :class="r.right.type">
                      <button class="plus" title="Comment on this line" aria-label="Comment on this line" @click="write(f.path, r.right)">+</button><Code :line="r.right" :paint="painted" />
                    </div>
                  </template>
                  <template v-else><span class="no none" /><div class="cell none" /></template>
                </div>
                <div v-else class="row one">
                  <span class="no" :class="(r.right ?? r.left)!.type">{{ r.left?.old }}</span>
                  <span class="no" :class="(r.right ?? r.left)!.type">{{ r.right?.new }}</span>
                  <div class="cell signed" :class="(r.right ?? r.left)!.type">
                    <button class="plus" title="Comment on this line" aria-label="Comment on this line" @click="write(f.path, (r.right ?? r.left)!)">+</button><Code :line="(r.right ?? r.left)!" :paint="painted" />
                  </div>
                </div>

                <template v-for="k in keysOf(f.path, r)" :key="k">
                  <template v-for="c in byLine.get(k)" :key="c.id">
                    <div v-if="draft?.id !== c.id" class="note" @click="rewrite(c)">
                      <span class="where">{{ c.side === 'old' ? 'Deleted line' : 'Line' }} {{ c.line }}</span>
                      <span class="text">{{ c.text }}</span>
                      <button class="btn ghost small" @click.stop="drop(c)">Delete</button>
                    </div>
                  </template>
                  <div v-if="draft?.key === k" class="note writing">
                    <textarea ref="draftInput" v-model="draft.text" rows="2" placeholder="Comment on this line (for the agent)" spellcheck="false" @keydown.stop="onDraftKey" />
                    <div class="acts">
                      <span class="hint"><kbd>Enter</kbd> save&emsp;<kbd>⌘Enter</kbd> save and send&emsp;<kbd>⇧Enter</kbd> new line&emsp;<kbd>Esc</kbd> cancel</span>
                      <button class="btn small primary" @click="keep">Comment</button>
                    </div>
                  </div>
                </template>
              </template>
            </div>
          </template>
          <button v-else-if="sizeOf(f) > BIG && !folded.has(f.path)" class="plain open" @click="toggle(f)">Large diff ({{ sizeOf(f) }} lines) — show</button>
        </section>
      </div>
    </div>

    <div v-if="comments.length" class="review">
      <span>{{ comments.length }} {{ comments.length === 1 ? 'comment' : 'comments' }}</span>
      <span class="grow" />
      <button class="btn ghost small" :class="{ del: arming }" @click="clearAll" @blur="arming = false">{{ arming ? 'Click again to delete' : 'Delete all' }}</button>
      <button class="btn small primary" title="Attach to the agent's input (⌘Enter)" @click="send"><Icon name="send" :size="12" /> Send to agent</button>
    </div>
    <div v-else-if="files.length" class="keys"><kbd>j</kbd><kbd>k</kbd> hunk&emsp;<kbd>[</kbd><kbd>]</kbd> file&emsp;<kbd>c</kbd> comment&emsp;<kbd>s</kbd> layout&emsp;<kbd>r</kbd> refresh</div>
  </div>
</template>

<style scoped>
.diff {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  outline: none;
  background: var(--ground);
}
.grow {
  flex: 1;
}
.add {
  color: var(--green);
}
.del {
  color: var(--red);
}
b {
  font-weight: 500;
}

.bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
  min-width: 0;
}
/* The views keep their names whole: in a narrow pane the totals and the layout button's word give way. */
.scopes {
  flex: none;
  display: flex;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  overflow: hidden;
}
.scope {
  padding: 2px 10px;
  font-size: 12px;
  color: var(--dim);
  border-right: 1px solid var(--line-strong);
}
.scope:last-child {
  border-right: 0;
}
.scope:hover {
  color: var(--bright);
}
.scope.on {
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 700;
}
.totals {
  font-size: 11.5px;
  color: var(--dim);
  font-family: var(--mono);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.about {
  flex: none;
  margin: 0;
  padding: 4px 12px;
  font-size: 11.5px;
  color: var(--dim);
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cols {
  flex: 1;
  min-height: 0;
  display: flex;
}
.list {
  flex: none;
  width: 212px;
  overflow-y: auto;
  border-right: 1px solid var(--line);
  padding: 4px 0;
}
.entry {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 3px 10px;
  font-size: 12px;
  text-align: left;
  border-left: 2px solid transparent;
}
.entry:hover {
  background: var(--raised);
}
.entry.on {
  background: var(--raised);
  border-left-color: var(--accent);
}
.entry .path {
  flex: 1;
  min-width: 0;
  display: flex;
  gap: 6px;
  overflow: hidden;
  white-space: nowrap;
}
.entry .name {
  flex: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text);
}
.entry .dir {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--faint);
  font-size: 11px;
}
.count {
  flex: none;
  display: flex;
  gap: 5px;
  font-family: var(--mono);
  font-size: 11px;
}
.status {
  flex: none;
  width: 15px;
  height: 15px;
  display: grid;
  place-items: center;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 700;
  border-radius: var(--radius);
  color: var(--on-accent);
  background: var(--warn);
}
.status.added {
  background: var(--green);
}
.status.deleted {
  background: var(--red);
}
.status.renamed {
  background: var(--blue);
}

.stream {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
}
.blank {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 56px 20px;
  color: var(--dim);
  font-family: var(--ui);
  text-align: center;
  user-select: none;
}
.blank p {
  margin: 0;
}
.blank .hint {
  color: var(--faint);
  font-size: 12px;
}

.file {
  border-bottom: 1px solid var(--line);
}
.file > header {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px 5px 10px;
  background: var(--raised);
  border-bottom: 1px solid var(--line);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.fold {
  flex: none;
  color: var(--dim);
  transition: transform 0.12s;
}
.fold.shut {
  transform: rotate(-90deg);
}
/* A long path gives up its folders, not the file's name. */
.file > header .path {
  display: flex;
  min-width: 0;
}
.file > header .dir {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--dim);
}
.file > header .name {
  flex: none;
  color: var(--bright);
  font-weight: 700;
}
.file > header:hover {
  background: var(--lift);
}
.file > header:hover .fold {
  color: var(--bright);
}
/* Inside boxes that clip: the ring is drawn inward. */
.file > header:focus-visible,
.scope:focus-visible,
.entry:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.plain {
  display: block;
  width: 100%;
  margin: 0;
  padding: 10px 14px;
  color: var(--faint);
  font-family: var(--ui);
  text-align: left;
  user-select: none;
}
.plain.open:hover {
  color: var(--accent);
}

.hunk {
  scroll-margin-top: 30px;
  border-left: 2px solid transparent;
}
.hunk.on {
  border-left-color: var(--accent);
}
.range {
  display: flex;
  gap: 12px;
  padding: 2px 12px;
  background: color-mix(in srgb, var(--accent) 7%, var(--ground));
  color: var(--dim);
  font-size: 11px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
  overflow: hidden;
  user-select: none;
}
.file > header + .hunk .range {
  border-top: 0;
}
.range .gap {
  color: var(--dim);
}
.range .context {
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
}

.row {
  display: grid;
}
.row.two {
  grid-template-columns: 44px minmax(0, 1fr) 44px minmax(0, 1fr);
}
.row.one {
  grid-template-columns: 44px 44px minmax(0, 1fr);
}
.no {
  padding: 0 7px 0 0;
  text-align: right;
  color: var(--faint);
  font-size: 11px;
  line-height: 1.7;
  user-select: none;
  background: var(--ink);
}
.no.add {
  background: color-mix(in srgb, var(--green) 14%, var(--ink));
  color: var(--dim);
}
.no.del {
  background: color-mix(in srgb, var(--red) 14%, var(--ink));
  color: var(--dim);
}
.cell {
  position: relative;
  min-width: 0;
  min-height: 1.55em;
  padding: 0 10px 0 10px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 4;
}
.row.two .cell:nth-child(2) {
  border-right: 1px solid var(--line);
}
.cell.signed {
  padding-left: 22px;
}
.cell.signed.add::before,
.cell.signed.del::before {
  position: absolute;
  left: 8px;
  color: var(--dim);
  user-select: none;
}
.cell.signed.add::before {
  content: '+';
}
.cell.signed.del::before {
  content: '−';
}
/* Changed lines keep the text's own colour (red text on red reads poorly); a stripe on the left says which they are. */
.cell.add {
  color: var(--text);
  background: var(--add-bg);
  box-shadow: inset 3px 0 color-mix(in srgb, var(--green) 70%, transparent);
}
.cell.del {
  color: var(--text);
  background: var(--del-bg);
  box-shadow: inset 3px 0 color-mix(in srgb, var(--red) 70%, transparent);
}
/* A wrapped line: its rest starts 4 columns deeper than the line's own indent. */
.code {
  display: block;
  padding-left: calc(var(--lead, 0ch) + 4ch);
  text-indent: calc(-1 * (var(--lead, 0ch) + 4ch));
}
.cell.none,
.no.none {
  background: repeating-linear-gradient(135deg, transparent 0 5px, rgba(var(--wash-rgb), 0.06) 5px 6px), var(--ink);
}
.cell :deep(mark) {
  color: inherit;
  border-radius: 1px;
}
.cell.add :deep(mark) {
  background: color-mix(in srgb, var(--green) 34%, transparent);
}
.cell.del :deep(mark) {
  background: color-mix(in srgb, var(--red) 34%, transparent);
}
.plus {
  position: absolute;
  left: -9px;
  top: 1px;
  z-index: 1;
  width: 17px;
  height: 17px;
  display: none;
  place-items: center;
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 700;
  font-size: 13px;
  line-height: 1;
  user-select: none;
}
.cell:hover > .plus {
  display: grid;
}

.note {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin: 4px 10px 6px 44px;
  padding: 6px 8px 6px 10px;
  border: 1px solid var(--line-strong);
  border-left: 2px solid var(--warn);
  border-radius: var(--radius);
  background: var(--raised);
  font-family: var(--ui);
  font-size: 12.5px;
  white-space: normal;
  cursor: text;
}
.note .where {
  flex: none;
  color: var(--warn);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.8;
  user-select: none;
}
.note .text {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.note.writing {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  border-left-color: var(--accent);
}
.note textarea {
  width: 100%;
  resize: vertical;
  min-height: 44px;
  padding: 6px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--ink);
  outline: none;
  line-height: 1.5;
}
.note textarea:focus {
  border-color: var(--accent);
}
.acts {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  user-select: none;
}
.acts .hint {
  color: var(--faint);
  font-size: 11px;
}
.adrift {
  padding: 8px 0 4px;
  border-bottom: 1px solid var(--line);
  font-family: var(--ui);
}
.adrift p {
  margin: 0 12px 2px;
  color: var(--faint);
  font-size: 11.5px;
}
.adrift .note {
  margin-left: 12px;
}

.review,
.keys {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px 5px 12px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
}
.review {
  background: color-mix(in srgb, var(--warn) 9%, var(--ground));
  color: var(--warn);
  font-weight: 700;
}
.keys {
  display: block;
  color: var(--faint);
  font-size: 11px;
  text-overflow: ellipsis;
}
</style>
