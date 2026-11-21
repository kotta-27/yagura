<script setup lang="ts">
// Real browser pages in a pane, as tabs. Areas of the one shown can be picked and handed to an agent.
import { computed, markRaw, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import DiffPane from './DiffPane.vue'
import Icon from './Icon.vue'
import { DESCRIBE_SELECTION, ELEMENT_BOX_AT, fileUrl } from '../agent'
import { sourceText } from '../../../shared/pick'
import type { PickedElement, PickedSource } from '../../../shared/pick'
import { addPage, closePage, currentPage, pagesOf, showPage, updatePage } from '../pages'
import type { WebPage } from '../pages'
import { attachPick, closeChanges, flash, focusPane, mayTakeFocus, registerWebview, SCREENS, screenOf, state, untilde } from '../store'
import type { Pane, Viewport } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const api = window.yagura

/** Electron's <webview> element. */
interface WebView extends HTMLElement {
  src: string
  reload(): void
  stop(): void
  goBack(): void
  goForward(): void
  canGoBack(): boolean
  canGoForward(): boolean
  getWebContentsId(): number
  getURL(): string
  executeJavaScript(code: string): Promise<any>
}

function normalize(input: string): string {
  const s = input.trim()
  if (!s) return ''
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(s)) return 'http://' + s
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || s.startsWith('about:')) return s
  if (s.startsWith('/') || s.startsWith('~')) return fileUrl(untilde(s))
  return 'http://' + s
}

// ── the pages, one <webview> each ───────────────────────────

/** How a page's <webview> is doing. */
interface View {
  el: WebView
  ready: boolean
  loading: boolean
  failed: string
  canBack: boolean
  canForward: boolean
}
const views = reactive<Record<string, View>>({})

pagesOf(props.pane)
const pages = computed(() => pagesOf(props.pane))
const shownId = computed(() => currentPage(props.pane).id)
/** The page in front: the one the bar, the keys and the agents act on. */
const view = computed<View | undefined>(() => views[shownId.value])
const wv = computed(() => view.value?.el)

// Each page's src is set once; later moves go through navigate(), so that the page
// telling us its new address does not load it a second time.
const srcs: Record<string, string> = {}
const srcOf = (p: WebPage) => (srcs[p.id] ??= normalize(p.url) || 'about:blank')

const pageName = (p: WebPage) => (!p.url ? 'New tab' : p.title && p.title !== 'Preview' ? p.title : p.url.replace(/^[a-z]+:\/\//i, ''))

// A ref function made once per page: a new one on every render would unbind and bind it again.
const binders = new Map<string, (el: unknown) => void>()
function binderOf(id: string) {
  let fn = binders.get(id)
  if (!fn) binders.set(id, (fn = (el) => bind(id, el as WebView | null)))
  return fn
}

function bind(id: string, el: WebView | null) {
  if (!el) {
    delete views[id]
    binders.delete(id)
    return
  }
  if (views[id]?.el === el) return
  views[id] = { el: markRaw(el), ready: false, loading: false, failed: '', canBack: false, canForward: false }
  const v = views[id]
  const shown = () => shownId.value === id
  const on = (name: string, fn: (e: any) => void) => el.addEventListener(name, fn as EventListener)
  on('dom-ready', () => {
    v.ready = true
    if (shown()) registerWebview(props.pane.id, el.getWebContentsId())
    applyScreen(v)
  })
  on('did-start-loading', () => (v.loading = true))
  on('did-stop-loading', () => {
    v.loading = false
    v.canBack = el.canGoBack()
    v.canForward = el.canGoForward()
  })
  const moved = (e: { url: string; isMainFrame?: boolean }) => {
    if (e.isMainFrame === false || e.url === 'about:blank') return
    updatePage(props.pane, id, { url: e.url })
    if (shown() && document.activeElement !== addressInput.value) address.value = e.url
    v.failed = ''
  }
  on('did-navigate', moved)
  on('did-navigate', () => applyScreen(v))
  on('did-navigate-in-page', moved)
  on('page-title-updated', (e) => e.title && updatePage(props.pane, id, { title: e.title }))
  on('did-fail-load', (e) => {
    // -3 is "aborted": a newer navigation replaced this one.
    if (e.isMainFrame && e.errorCode !== -3) v.failed = `${e.errorDescription} (${e.validatedURL})`
  })
  // Clicks inside the page never reach this window; its focus is how we hear of them.
  on('focus', () => focusPane(props.pane.id))
}

function newTab() {
  addPage(props.pane)
  props.pane.changesShown = false
}
function closeTab(id: string) {
  closePage(props.pane, id)
}
function choosePage(i: number) {
  showPage(props.pane, i)
  props.pane.changesShown = false
}

// ── the Changes, kept as a tab beside the pages ─────────────
// Behind it the page in front stays the one the agents, the keys and ⇧⌘P act on.

const changes = computed(() => (props.pane.changes ? state.panes[props.pane.changes] : undefined))
const changesShown = computed(() => !!changes.value && !!props.pane.changesShown)

// Another page in front: the bar, the agents and the keys move over to it.
watch(
  shownId,
  () => {
    cancelSelect()
    address.value = props.pane.url ?? ''
    const v = view.value
    registerWebview(props.pane.id, v?.ready ? v.el.getWebContentsId() : null)
    if (props.focused && !changesShown.value && mayTakeFocus()) {
      if (shownAddress.value) v?.el.focus()
      else addressInput.value?.focus()
    }
  },
  { flush: 'post' },
)

// ── the address ─────────────────────────────────────────────

const address = ref(props.pane.url ?? '')
const addressInput = ref<HTMLInputElement>()

function navigate(input: string) {
  const url = normalize(input)
  const v = view.value
  if (!url || !v) return
  v.failed = ''
  updatePage(props.pane, shownId.value, { url })
  address.value = url
  // Going to the page already shown is a reload; asked for as a new load, it is reported as aborted.
  if (v.ready && v.el.getURL() === url) v.el.reload()
  else v.el.src = url
}

/** Esc puts the page's own address back over what was typed and not gone to. */
function revertAddress(e: KeyboardEvent) {
  if (e.isComposing) return
  address.value = props.pane.url ?? ''
  nextTick(() => addressInput.value?.select())
}
const shownAddress = computed(() => (address.value === 'about:blank' ? '' : address.value))

// ── the screen the page is laid out for ─────────────────────

const viewEl = ref<HTMLElement>()
const room = ref({ width: 0, height: 0 })
const sizeMenu = ref(false)
const customWidth = ref('')

/** The page's own size and how much it is shrunk to fit the pane; null when it simply fills the pane. */
const frame = computed(() => {
  const v = props.pane.viewport
  const { width: rw, height: rh } = room.value
  if (!v || !rw || !rh) return null
  const scale = Math.min(1, rw / v.width, v.height ? rh / v.height : 1)
  const height = v.height ?? Math.round(rh / scale)
  const boxW = Math.round(v.width * scale)
  const boxH = v.height ? Math.round(v.height * scale) : rh
  return { width: v.width, height, scale, mobile: v.mobile, boxW, boxH, left: Math.round((rw - boxW) / 2), top: Math.round((rh - boxH) / 2) }
})
const stageStyle = computed(() => {
  const f = frame.value
  return f ? { left: f.left + 'px', top: f.top + 'px', width: f.boxW + 'px', height: f.boxH + 'px' } : undefined
})
const screenName = computed(() => {
  const v = props.pane.viewport
  if (!v) return 'Fit'
  const known = SCREENS.find((x) => x.view?.width === v.width)?.name ?? 'Width'
  return `${known} ${v.width}`
})
const zoomNote = computed(() => (frame.value && frame.value.scale < 0.995 ? `${Math.round(frame.value.scale * 100)}%` : ''))

function setScreen(view: Viewport | null) {
  props.pane.viewport = view
  sizeMenu.value = false
}
function setCustom() {
  const n = Math.round(Number(customWidth.value))
  if (!(n >= 240 && n <= 3840)) return flash('Width must be a number from 240 to 3840', true)
  setScreen(screenOf(n))
  customWidth.value = ''
}

/**
 * Tells a page's process which screen to pretend to have (it forgets on some navigations, so this is
 * repeated). Every page of the pane shares the pane's screen; without one given, all are told.
 */
function applyScreen(only?: View) {
  const f = frame.value
  for (const v of only ? [only] : Object.values(views)) {
    if (v.ready) api.emulateWeb(v.el.getWebContentsId(), f ? { width: f.width, height: f.height, scale: f.scale, mobile: f.mobile } : null)
  }
}
watch(frame, () => applyScreen(), { deep: true })

let sizes: ResizeObserver | undefined
// The window's zoom is part of the page's scale, so a change of it redraws the page to fit again.
const offZoom = api.onZoom?.(() => applyScreen())
onUnmounted(() => {
  sizes?.disconnect()
  offZoom?.()
  registerWebview(props.pane.id, null)
})

onMounted(() => {
  sizes = new ResizeObserver(([e]) => (room.value = { width: e.contentRect.width, height: e.contentRect.height }))
  sizes.observe(viewEl.value!)
  if (!props.pane.url) nextTick(() => addressInput.value?.focus())
})

// Focused, it takes the keys: the page, or the address field while there is no page yet.
// After the frame is drawn, so a tab just shown (or a dialog just closed) is there to focus.
watch(
  () => [props.focused, state.overlay, changesShown.value] as const,
  ([focused, overlay, behind]) => {
    if (!focused || overlay || behind) return
    nextTick(() => requestAnimationFrame(() => {
      if (!props.focused || changesShown.value || !mayTakeFocus() || document.activeElement === addressInput.value) return
      if (shownAddress.value) wv.value?.focus()
      else addressInput.value?.focus()
    }))
  },
)

// ⌘[ ⌘] ⌘L, asked of this page.
watch(
  () => props.pane.nav?.at,
  () => {
    const what = props.pane.nav?.what
    if (what === 'back' && wv.value?.canGoBack()) wv.value.goBack()
    else if (what === 'forward' && wv.value?.canGoForward()) wv.value.goForward()
    else if (what === 'address') nextTick(() => addressInput.value?.select())
  },
)

watch(
  () => props.pane.reloadTick,
  () => view.value?.ready && view.value.el.reload(),
)
watch(
  () => props.pane.goTick,
  () => navigate(props.pane.url ?? ''),
)


// ── picking an area ─────────────────────────────────────────

interface Box {
  x: number
  y: number
  width: number
  height: number
}
const selecting = ref(false)
const pickLayer = ref<HTMLElement>()
const hover = ref<(Box & { tag: string }) | null>(null)
const anchor = ref<{ x: number; y: number } | null>(null)
const marquee = ref<Box | null>(null)
const capturing = ref(false)

/**
 * How many of the window's CSS pixels one of the page's takes up. Measured, not worked out: the
 * window's zoom (which the page does not share) and a screen size drawn to fit both change it.
 */
let pageScale = 1
async function measurePage() {
  const inner = await wv.value!.executeJavaScript('innerWidth').catch(() => 0)
  const box = wv.value!.getBoundingClientRect().width
  pageScale = inner > 0 && box > 0 ? box / inner : (frame.value?.scale ?? 1)
}

async function startSelect() {
  // Picking is done on the page: it comes forward from behind the Changes.
  props.pane.changesShown = false
  if (!view.value?.ready || !props.pane.url) return flash('Open a page first', true)
  await measurePage()
  selecting.value = true
  hover.value = null
  marquee.value = null
  nextTick(() => pickLayer.value?.focus())
}
function cancelSelect() {
  selecting.value = false
  anchor.value = null
  marquee.value = null
}
watch(() => props.pane.selectTick, startSelect)

const at = (e: MouseEvent) => {
  const b = pickLayer.value!.getBoundingClientRect()
  return { x: e.clientX - b.left, y: e.clientY - b.top }
}

let asking = false
function onMove(e: MouseEvent) {
  const p = at(e)
  if (anchor.value) {
    const a = anchor.value
    marquee.value = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), width: Math.abs(p.x - a.x), height: Math.abs(p.y - a.y) }
    return
  }
  // The element under the pointer lights up: a click will take it whole.
  if (asking) return
  asking = true
  // The page counts in its own pixels; drawn smaller (or the window zoomed), a point of the pane is a point further in.
  const k = pageScale
  wv.value!
    .executeJavaScript(`(${ELEMENT_BOX_AT})(${p.x / k}, ${p.y / k})`)
    .then((box) => selecting.value && !anchor.value && (hover.value = box && { ...box, x: box.x * k, y: box.y * k, width: box.width * k, height: box.height * k }))
    .catch(() => {})
    .finally(() => (asking = false))
}

async function onUp() {
  if (!anchor.value) return
  const dragged = marquee.value && marquee.value.width > 6 && marquee.value.height > 6 ? marquee.value : null
  const area: Box | null = dragged ?? (hover.value ? { x: hover.value.x, y: hover.value.y, width: hover.value.width, height: hover.value.height } : null)
  anchor.value = null
  if (!area) return cancelSelect()
  capturing.value = true
  try {
    const el = wv.value!
    const k = pageScale
    const inPage = { x: area.x / k, y: area.y / k, width: area.width / k, height: area.height / k }
    const elements: PickedElement[] = await el.executeJavaScript(`(${DESCRIBE_SELECTION})(${JSON.stringify(inPage)})`).catch(() => [])
    // Where each is written in the source, when the page says which component drew it (a framework in development does).
    const sources: (PickedSource | null)[] = elements.length ? await api.pickSources(props.pane.cwd, JSON.parse(JSON.stringify(elements.slice(0, 6)))).catch(() => []) : []
    // A click takes the element with a little air around it; never beyond the page's view.
    const pad = dragged ? 0 : 6
    const view = pickLayer.value!.getBoundingClientRect()
    const x = Math.max(0, area.x - pad)
    const y = Math.max(0, area.y - pad)
    const cut = { x, y, width: Math.min(view.width, area.x + area.width + pad) - x, height: Math.min(view.height, area.y + area.height + pad) - y }
    const shot = await api.captureWeb(el.getWebContentsId(), cut)
    if (!shot) throw new Error('capture failed')
    const screen = frame.value ? `. Shown at a screen width of ${frame.value.width}px (${frame.value.mobile ? 'mobile' : 'desktop'})` : ''
    let note = `Area selected on ${props.pane.url} (attached image). Position in the page: x=${Math.round(cut.x / k)} y=${Math.round(cut.y / k)} width=${Math.round(cut.width / k)} height=${Math.round(cut.height / k)} (CSS px)${screen}`
    if (elements.length) {
      note += '\nElements in the area:\n' + elements.slice(0, 6).map((it, i) => `- \`${it.selector}\`${it.text ? ` — "${it.text.slice(0, 60)}"` : ''}${sources[i] ? ` → ${sourceText(sources[i]!)}` : ''}`).join('\n')
      if (sources.some(Boolean)) note += '\n(→ is where the element is written: the file of the component that draws it, and the line when it could be told.)'
      note += `\nHTML of the first element: ${elements[0].html}`
    }
    cancelSelect()
    attachPick(props.pane.id, { path: shot.path, label: '', note })
  } catch {
    flash("Couldn't capture the area", true)
    cancelSelect()
  } finally {
    capturing.value = false
  }
}

const boxStyle = (b: Box) => ({ left: b.x + 'px', top: b.y + 'px', width: b.width + 'px', height: b.height + 'px' })

// ── what an agent does in the page, shown over it ───────────

/** A click (a ripple where it landed and the element outlined), a field being typed into, or a key pressed. */
interface ShownMark {
  id: number
  kind: 'click' | 'type' | 'press'
  box?: Box
  point?: { x: number; y: number }
  key?: string
}
/** How long each stays, in ms (the animations in the styles below fit in these). */
const MARK_MS = { click: 900, type: 1600, press: 1200 }
const marks = ref<ShownMark[]>([])
let markSeq = 0

/**
 * The agent's cursor: it glides to where the agent clicks or types (main waits `travel` ms before
 * acting, so the page answers as it arrives), presses there, and fades after a while with nothing
 * to do, coming back from where it was. Drawn over the page like the marks, never in it.
 */
const cursor = ref<{ x: number; y: number; travel: number; shown: boolean; down: boolean } | null>(null)
/** Idle this long, the cursor fades. */
const CURSOR_IDLE_MS = 3000
/** A main process from before the cursor gives no travel time: it glides this fast, the page a little ahead of it. */
const TRAVEL_FALLBACK_MS = 200
const timers = new Set<number>()
const later = (fn: () => void, ms: number) => {
  const t = window.setTimeout(() => (timers.delete(t), fn()), ms)
  timers.add(t)
}
let idle = 0

async function glide(to: { x: number; y: number }, travel: number) {
  clearTimeout(idle)
  if (!cursor.value?.shown) {
    // Comes in where it last was (the middle of the page the first time), and sets off once drawn there.
    const box = wv.value?.getBoundingClientRect()
    const from = cursor.value ?? { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) / 2 }
    cursor.value = { x: from.x, y: from.y, travel: 0, shown: true, down: false }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  }
  cursor.value = { ...cursor.value!, x: to.x, y: to.y, travel }
}
function rest() {
  clearTimeout(idle)
  idle = window.setTimeout(() => cursor.value && (cursor.value = { ...cursor.value, shown: false }), CURSOR_IDLE_MS)
}

const offMark = api.onWebMark?.((wcId: number, m: { kind: ShownMark['kind']; x?: number; y?: number; box?: Box; vw?: number; key?: string; travel?: number }) => {
  if (!view.value?.ready || !wv.value || wcId !== wv.value.getWebContentsId()) return
  // The page counts in its own pixels, which the pane may draw smaller.
  const k = m.vw ? wv.value.getBoundingClientRect().width / m.vw : 1
  const shown: ShownMark = {
    id: ++markSeq,
    kind: m.kind,
    box: m.box && { x: m.box.x * k, y: m.box.y * k, width: m.box.width * k, height: m.box.height * k },
    point: m.x !== undefined && m.y !== undefined ? { x: m.x * k, y: m.y * k } : undefined,
    key: m.key,
  }
  // A click goes where it lands; typing, to the start of the field (not over what is typed).
  const b = shown.box
  const target = shown.point ?? (m.kind === 'type' && b ? { x: b.x + Math.min(18, b.width / 2), y: b.y + b.height / 2 } : null)
  const travel = target ? (m.travel ?? TRAVEL_FALLBACK_MS) : 0
  if (target) void glide(target, travel)
  // What it did shows once the cursor is there. A field typed into or a key pressed replaces the one before; clicks can overlap.
  const put = () => {
    marks.value = [...marks.value.filter((x) => m.kind === 'click' || x.kind !== m.kind), shown]
    later(() => (marks.value = marks.value.filter((x) => x.id !== shown.id)), MARK_MS[m.kind])
    if (m.kind === 'click' && cursor.value) {
      cursor.value = { ...cursor.value, down: true }
      later(() => cursor.value && (cursor.value = { ...cursor.value, down: false }), 140)
    }
    if (target) rest()
  }
  if (travel) later(put, travel)
  else put()
})
onUnmounted(() => {
  offMark?.()
  clearTimeout(idle)
  timers.forEach((t) => clearTimeout(t))
})
</script>

<template>
  <div class="web">
    <div v-if="pages.length > 1 || changes" class="pages" role="tablist">
      <div
        v-for="(p, i) in pages"
        :key="p.id"
        class="page"
        :class="{ on: i === pane.page && !changesShown }"
        role="tab"
        :aria-selected="i === pane.page && !changesShown"
        :title="p.url || 'New tab'"
        @click="choosePage(i)"
        @auxclick.middle.prevent="closeTab(p.id)"
      >
        <span class="page-name">{{ pageName(p) }}</span>
        <button class="page-close" title="Close tab" @click.stop="closeTab(p.id)"><Icon name="close" :size="10" /></button>
      </div>
      <div
        v-if="changes"
        class="page changes-tab"
        :class="{ on: changesShown }"
        role="tab"
        :aria-selected="changesShown"
        title="Changes (⇧⌘G)"
        @click="pane.changesShown = true"
        @auxclick.middle.prevent="closeChanges(pane.id)"
      >
        <Icon name="diff" :size="11" />
        <span class="page-name">Changes</span>
        <button class="page-close" title="Close Changes" @click.stop="closeChanges(pane.id)"><Icon name="close" :size="10" /></button>
      </div>
    </div>
    <!-- The Changes lie over the page rather than hiding it: the page keeps its size, its screen and its place. -->
    <div class="body">
    <div class="bar" :inert="changesShown">
      <button class="btn ghost small icon" title="Back" :disabled="!view?.canBack" @click="wv?.goBack()"><Icon name="back" :size="13" /></button>
      <button class="btn ghost small icon" title="Forward" :disabled="!view?.canForward" @click="wv?.goForward()"><Icon name="forward" :size="13" /></button>
      <button class="btn ghost small icon" :title="view?.loading ? 'Stop' : 'Reload'" :disabled="!pane.url" @click="view?.loading ? wv?.stop() : view?.ready && wv?.reload()"><i v-if="view?.loading" class="spinner" /><Icon v-else name="reload" :size="13" /></button>
      <input
        ref="addressInput"
        :value="shownAddress"
        class="field address selectable"
        placeholder="URL (e.g. localhost:3000) or file path"
        spellcheck="false"
        @input="address = ($event.target as HTMLInputElement).value"
        @keydown.enter.prevent="!$event.isComposing && navigate(address)"
        @keydown.esc="revertAddress"
        @focus="($event.target as HTMLInputElement).select()"
      />
      <div class="size" @keydown.esc="sizeMenu = false">
        <button class="btn small" :class="{ set: !!pane.viewport }" title="Screen size (⇧⌘M to switch)" :aria-expanded="sizeMenu" @click="sizeMenu = !sizeMenu">
          <Icon name="screen" :size="13" /><span class="word">{{ screenName }}</span><span v-if="zoomNote" class="zoom">{{ zoomNote }}</span>
        </button>
        <template v-if="sizeMenu">
          <div class="shade" @mousedown="sizeMenu = false" />
          <div class="size-menu">
            <button v-for="x in SCREENS" :key="x.name" class="choice" :class="{ on: (x.view?.width ?? 0) === (pane.viewport?.width ?? 0) }" @click="setScreen(x.view)">
              <span>{{ x.name }}</span>
              <span class="dim">{{ x.view ? (x.view.height ? `${x.view.width} × ${x.view.height}` : `width ${x.view.width}`) : '' }}</span>
            </button>
            <form class="custom" @submit.prevent="setCustom">
              <span>Custom width</span>
              <input v-model="customWidth" class="field" inputmode="numeric" placeholder="px" spellcheck="false" />
            </form>
          </div>
        </template>
      </div>
      <button class="btn small" :class="{ primary: selecting }" title="Select an area and send it to the agent (⇧⌘S)" :disabled="!pane.url" @click="selecting ? cancelSelect() : startSelect()">
        <Icon name="pick" :size="13" /><span class="word">{{ selecting ? 'Selecting' : 'Select area' }}</span>
      </button>
      <button class="btn ghost small icon" title="Open in browser" :disabled="!pane.url" @click="pane.url && api.openUrl(pane.url)"><Icon name="external" :size="13" /></button>
      <button class="btn ghost small icon new-page" title="New tab" @click="newTab"><Icon name="plus" :size="13" /></button>
    </div>

    <div ref="viewEl" class="view" :class="{ framed: !!frame }" :inert="changesShown">
      <div class="stage" :style="stageStyle">
        <!-- Pages behind stay loaded (hidden, not removed), so going back to one finds it as it was. -->
        <webview v-for="p in pages" :key="p.id" :ref="binderOf(p.id)" :class="{ behind: p.id !== shownId }" :src="srcOf(p)" allowpopups />
        <div v-if="cursor" class="cursor-layer" aria-hidden="true">
          <div
            class="agent-cursor"
            :class="{ shown: cursor.shown, down: cursor.down }"
            :style="{ transform: `translate(${cursor.x}px, ${cursor.y}px)`, '--travel': cursor.travel + 'ms' }"
          >
            <svg width="20" height="22" viewBox="0 0 20 22"><path d="M3 2v16.5l4.4-4.1 2.9 6.4 2.9-1.3-2.8-6.3H16Z" /></svg>
          </div>
        </div>
        <div v-if="marks.length" class="marks" aria-hidden="true">
          <template v-for="m in marks" :key="m.id">
            <div v-if="m.box" class="mark-box" :class="m.kind" :style="boxStyle(m.box)" />
            <div v-if="m.point" class="mark-click" :style="{ left: m.point.x + 'px', top: m.point.y + 'px' }"><i /><i /></div>
            <div v-if="m.key" class="mark-key"><kbd>{{ m.key }}</kbd></div>
          </template>
        </div>
        <div
          v-if="selecting"
          ref="pickLayer"
          class="pick"
          :class="{ capturing }"
          tabindex="-1"
          @mousedown.prevent="anchor = at($event)"
          @mousemove="onMove"
          @mouseup="onUp"
          @mouseleave="hover = null"
          @keydown.esc="cancelSelect"
        >
          <div v-if="hover && !marquee" class="hover" :style="boxStyle(hover)"><span>{{ hover.tag }}</span></div>
          <div v-if="marquee" class="marquee" :style="boxStyle(marquee)" />
          <div class="pick-hint">Drag to select an area / click to pick an element&emsp;<kbd>Esc</kbd> cancel</div>
        </div>
      </div>

      <div v-if="!pane.url" class="blank">
        <Icon name="web" :size="26" />
        <p>Enter a URL above</p>
        <p class="hint">For a dev server, try <code>localhost:3000</code></p>
      </div>
      <div v-else-if="view?.failed" class="blank err">
        <p>Couldn't open the page</p>
        <p class="hint">{{ view?.failed }}</p>
        <button class="btn" @click="navigate(pane.url!)"><Icon name="reload" :size="13" /> Try again</button>
      </div>
    </div>
    <div v-if="changes" v-show="changesShown" class="changes">
      <DiffPane :pane="changes" :focused="focused && changesShown" />
    </div>
    </div>
  </div>
</template>

<style scoped>
.web {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}
/* A narrow pane keeps its buttons and drops their words. */
@container (max-width: 560px) {
  .bar .word {
    display: none;
  }
}
.bar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--line);
  background: var(--raised);
}
/* The pages open in this preview; shown only once there are two. The one in front opens onto the bar. */
.pages {
  flex: none;
  display: flex;
  align-items: flex-end;
  gap: 2px;
  padding: 4px 8px 0;
  border-bottom: 1px solid var(--line);
  background: var(--ground);
  overflow-x: auto;
  scrollbar-width: none;
}
.page {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 180px;
  min-width: 72px;
  height: 25px;
  padding: 0 4px 0 10px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: var(--radius) var(--radius) 0 0;
  color: var(--dim);
  font-size: 12px;
  cursor: default;
}
.page:hover {
  color: var(--text);
  background: rgba(var(--wash-rgb), 0.03);
}
.page.on {
  color: var(--bright);
  background: var(--raised);
  border-color: var(--line);
  margin-bottom: -1px;
  height: 26px;
}
.page-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.page-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 17px;
  height: 17px;
  border-radius: var(--radius);
  color: var(--faint);
  opacity: 0;
}
.page:hover .page-close,
.page.on .page-close {
  opacity: 1;
}
.page-close:hover {
  background: var(--lift);
  color: var(--text);
}
.address {
  flex: 1;
  min-width: 60px;
  height: 24px;
  font-family: var(--mono);
  font-size: 12px;
  margin: 0 4px;
}
.bar .btn {
  gap: 5px;
  white-space: nowrap;
}
.size {
  position: relative;
}
.size .btn.set {
  border-color: var(--accent-deep);
  color: var(--accent);
}
.zoom {
  color: var(--faint);
  font-family: var(--mono);
  font-size: 11px;
}
.shade {
  position: fixed;
  inset: 0;
  z-index: 20;
}
.size-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 5px);
  z-index: 21;
  width: 232px;
  padding: 5px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.5);
}
.choice {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 4px 9px;
  border-radius: var(--radius);
  text-align: left;
}
.choice:hover {
  background: var(--lift);
}
.choice.on {
  box-shadow: inset 2px 0 0 var(--accent);
  color: var(--bright);
}
.dim {
  color: var(--faint);
  font-family: var(--mono);
  font-size: 11.5px;
}
.custom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 4px;
  padding: 6px 9px 3px;
  border-top: 1px solid var(--line);
  color: var(--dim);
  font-size: 12px;
}
.custom .field {
  width: 86px;
  height: 22px;
  font-family: var(--mono);
  font-size: 12px;
}
.body {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}
.changes {
  position: absolute;
  inset: 0;
  z-index: 5;
}
.view {
  flex: 1;
  min-height: 0;
  position: relative;
  background: #fff;
}
/* A page laid out for another screen sits on the pane like a sheet on a desk. */
.view.framed {
  background: repeating-linear-gradient(135deg, transparent 0 7px, rgba(var(--wash-rgb), 0.02) 7px 8px), var(--ink);
}
.stage {
  position: absolute;
  inset: 0;
  background: #fff;
}
.view.framed .stage {
  inset: auto;
  box-shadow: 0 0 0 1px var(--line-strong), 0 10px 40px rgba(0, 0, 0, 0.45);
}
webview {
  position: absolute;
  inset: 0;
}
/* Kept laid out at full size, so a page behind needs no re-layout when it comes forward. */
webview.behind {
  visibility: hidden;
  pointer-events: none;
}
.blank {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 6px;
  background: var(--ground);
  color: var(--dim);
}
.blank p {
  margin: 0;
}
.blank .hint {
  font-size: 12px;
  color: var(--faint);
  max-width: 460px;
  text-align: center;
  word-break: break-all;
}
.blank.err p:first-child {
  color: var(--red);
  font-weight: 700;
}
.blank code {
  font-family: var(--mono);
  color: var(--code);
}

.pick {
  position: absolute;
  inset: 0;
  cursor: crosshair;
  outline: none;
  background: rgba(var(--ink-rgb), 0.12);
  box-shadow: inset 0 0 0 2px var(--accent);
}
.pick.capturing {
  cursor: progress;
}
.hover {
  position: absolute;
  border: 1.5px solid var(--accent);
  background: rgba(var(--accent-rgb), 0.16);
  border-radius: 2px;
  pointer-events: none;
  transition: all 0.06s linear;
}
.hover span {
  position: absolute;
  left: -1.5px;
  bottom: 100%;
  padding: 0 5px;
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 16px;
  background: var(--accent);
  color: var(--on-accent);
  border-radius: var(--radius) var(--radius) 0 0;
  white-space: nowrap;
}
.marquee {
  position: absolute;
  border: 1.5px dashed var(--accent);
  background: rgba(var(--accent-rgb), 0.14);
  box-shadow: 0 0 0 9999px rgba(var(--ink-rgb), 0.35);
  pointer-events: none;
}
.pick-hint {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  padding: 5px 12px;
  border-radius: var(--radius);
  background: rgba(var(--ink-rgb), 0.92);
  border: 1px solid var(--accent-deep);
  color: var(--text);
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
}
.marks {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.mark-box {
  position: absolute;
  border: 2px solid var(--accent);
  border-radius: 3px;
  background: rgba(var(--accent-rgb), 0.12);
  animation: mark-fade 0.9s ease-out forwards;
}
.mark-box.type {
  border-style: dashed;
  animation-duration: 1.6s;
}
@keyframes mark-fade {
  0%, 45% { opacity: 1; }
  100% { opacity: 0; }
}
/* A dot where the click landed, with two rings spreading out from it. */
.mark-click {
  position: absolute;
  width: 0;
  height: 0;
}
.mark-click::before {
  content: '';
  position: absolute;
  left: -6px;
  top: -6px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 2px rgba(var(--ink-rgb), 0.7);
  animation: mark-fade 0.9s ease-out forwards;
}
.mark-click i {
  position: absolute;
  left: -28px;
  top: -28px;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  border: 2.5px solid var(--accent);
  animation: mark-ring 0.7s ease-out forwards;
}
.mark-click i + i {
  animation-delay: 0.15s;
  opacity: 0;
}
@keyframes mark-ring {
  from { transform: scale(0.2); opacity: 1; }
  to { transform: scale(1); opacity: 0; }
}
.mark-key {
  position: absolute;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  animation: mark-fade 1.2s ease-out forwards;
}
.mark-key kbd {
  display: block;
  padding: 4px 12px;
  border-radius: var(--radius);
  border: 1px solid var(--accent);
  background: rgba(var(--ink-rgb), 0.92);
  color: var(--text);
  font-family: var(--mono);
  font-size: 13px;
}
/* The agent's cursor: the arrow's tip (3, 2) is the point it stands on. */
.cursor-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.agent-cursor {
  position: absolute;
  left: -3px;
  top: -2px;
  opacity: 0;
  transition:
    transform var(--travel) cubic-bezier(0.3, 0.7, 0.25, 1),
    opacity 0.25s;
}
.agent-cursor.shown {
  opacity: 1;
}
.agent-cursor svg {
  display: block;
  overflow: visible;
  transform-origin: 3px 2px;
  transition: scale 0.12s;
  filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.45));
}
.agent-cursor.down svg {
  scale: 0.82;
}
.agent-cursor path {
  fill: var(--accent);
  stroke: var(--ink);
  stroke-width: 1.4;
  stroke-linejoin: round;
}
@media (prefers-reduced-motion: reduce) {
  .mark-click i { display: none; }
  .agent-cursor { transition: opacity 0.25s; }
}
</style>
