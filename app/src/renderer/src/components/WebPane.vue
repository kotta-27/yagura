<script setup lang="ts">
// A real browser page in a pane. Areas of it can be picked and handed to an agent.
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { DESCRIBE_SELECTION, ELEMENT_BOX_AT, fileUrl } from '../agent'
import { attachPick, flash, focusPane, SCREENS, screenOf, untilde } from '../store'
import type { Pane, Viewport } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const api = window.yagura

/** Electron's <webview> element. */
interface WebView extends HTMLElement {
  src: string
  reload(): void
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

// The element's src is set once; later moves go through navigate(), so that the page
// telling us its new address does not load it a second time.
const initial = normalize(props.pane.url ?? '') || 'about:blank'
const wv = ref<WebView>()
const address = ref(props.pane.url ?? '')
const addressInput = ref<HTMLInputElement>()
const loading = ref(false)
const failed = ref('')
const canBack = ref(false)
const canForward = ref(false)
let ready = false

function navigate(input: string) {
  const url = normalize(input)
  if (!url || !wv.value) return
  failed.value = ''
  props.pane.url = url
  address.value = url
  // Going to the page already shown is a reload; asked for as a new load, it is reported as aborted.
  if (ready && wv.value.getURL() === url) wv.value.reload()
  else wv.value.src = url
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
  if (!v) return '合わせる'
  const known = SCREENS.find((x) => x.view?.width === v.width)?.name ?? '幅'
  return `${known} ${v.width}`
})
const zoomNote = computed(() => (frame.value && frame.value.scale < 0.995 ? `${Math.round(frame.value.scale * 100)}%` : ''))

function setScreen(view: Viewport | null) {
  props.pane.viewport = view
  sizeMenu.value = false
}
function setCustom() {
  const n = Math.round(Number(customWidth.value))
  if (!(n >= 240 && n <= 3840)) return flash('幅は 240〜3840 の数字で', true)
  setScreen(screenOf(n))
  customWidth.value = ''
}

/** Tells the page's process which screen to pretend to have (it forgets on some navigations, so this is repeated). */
function applyScreen() {
  if (!ready || !wv.value) return
  const f = frame.value
  api.emulateWeb(wv.value.getWebContentsId(), f ? { width: f.width, height: f.height, scale: f.scale, mobile: f.mobile } : null)
}
watch(frame, applyScreen, { deep: true })

let sizes: ResizeObserver | undefined
onUnmounted(() => sizes?.disconnect())

onMounted(() => {
  const el = wv.value!
  const on = (name: string, fn: (e: any) => void) => el.addEventListener(name, fn as EventListener)
  on('dom-ready', () => {
    ready = true
    applyScreen()
  })
  sizes = new ResizeObserver(([e]) => (room.value = { width: e.contentRect.width, height: e.contentRect.height }))
  sizes.observe(viewEl.value!)
  on('did-start-loading', () => (loading.value = true))
  on('did-stop-loading', () => {
    loading.value = false
    canBack.value = el.canGoBack()
    canForward.value = el.canGoForward()
  })
  const moved = (e: { url: string; isMainFrame?: boolean }) => {
    if (e.isMainFrame === false || e.url === 'about:blank') return
    props.pane.url = e.url
    if (document.activeElement !== addressInput.value) address.value = e.url
    failed.value = ''
  }
  on('did-navigate', moved)
  on('did-navigate', applyScreen)
  on('did-navigate-in-page', moved)
  on('page-title-updated', (e) => (props.pane.title = e.title || props.pane.title))
  on('did-fail-load', (e) => {
    // -3 is "aborted": a newer navigation replaced this one.
    if (e.isMainFrame && e.errorCode !== -3) failed.value = `${e.errorDescription}（${e.validatedURL}）`
  })
  // Clicks inside the page never reach this window; its focus is how we hear of them.
  on('focus', () => focusPane(props.pane.id))
  if (!props.pane.url) nextTick(() => addressInput.value?.focus())
})

watch(
  () => props.pane.reloadTick,
  () => ready && wv.value?.reload(),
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

function startSelect() {
  if (!ready || !props.pane.url) return flash('ページを開いてから選んでください', true)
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
  // The page counts in its own pixels; drawn smaller, a point of the pane is a point further in.
  const k = frame.value?.scale ?? 1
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
    const k = frame.value?.scale ?? 1
    const inPage = { x: area.x / k, y: area.y / k, width: area.width / k, height: area.height / k }
    const elements: { selector: string; text: string; html: string }[] = await el.executeJavaScript(`(${DESCRIBE_SELECTION})(${JSON.stringify(inPage)})`).catch(() => [])
    // A click takes the element with a little air around it; never beyond the page's view.
    const pad = dragged ? 0 : 6
    const view = pickLayer.value!.getBoundingClientRect()
    const x = Math.max(0, area.x - pad)
    const y = Math.max(0, area.y - pad)
    const cut = { x, y, width: Math.min(view.width, area.x + area.width + pad) - x, height: Math.min(view.height, area.y + area.height + pad) - y }
    const shot = await api.captureWeb(el.getWebContentsId(), cut)
    if (!shot) throw new Error('capture failed')
    const screen = frame.value ? `。画面幅 ${frame.value.width}px（${frame.value.mobile ? 'モバイル' : 'PC'}）として表示中` : ''
    let note = `${props.pane.url} で選んだ範囲（添付画像）。ページ内の位置 x=${Math.round(cut.x / k)} y=${Math.round(cut.y / k)} 幅=${Math.round(cut.width / k)} 高さ=${Math.round(cut.height / k)}（CSS px）${screen}`
    if (elements.length) {
      note += '\n範囲内の要素:\n' + elements.slice(0, 6).map((it) => `- \`${it.selector}\`${it.text ? ` — 「${it.text.slice(0, 60)}」` : ''}`).join('\n')
      note += `\n先頭の要素の HTML: ${elements[0].html}`
    }
    cancelSelect()
    attachPick(props.pane.id, { path: shot.path, label: '', note })
  } catch {
    flash('範囲を切り取れませんでした', true)
    cancelSelect()
  } finally {
    capturing.value = false
  }
}

const boxStyle = (b: Box) => ({ left: b.x + 'px', top: b.y + 'px', width: b.width + 'px', height: b.height + 'px' })
</script>

<template>
  <div class="web">
    <div class="bar">
      <button class="btn ghost small icon" title="戻る" :disabled="!canBack" @click="wv?.goBack()"><Icon name="back" :size="13" /></button>
      <button class="btn ghost small icon" title="進む" :disabled="!canForward" @click="wv?.goForward()"><Icon name="forward" :size="13" /></button>
      <button class="btn ghost small icon" title="再読み込み" @click="wv?.reload()"><i v-if="loading" class="spinner" /><Icon v-else name="reload" :size="13" /></button>
      <input
        ref="addressInput"
        :value="shownAddress"
        class="field address selectable"
        placeholder="URL（例: localhost:3000）またはファイルのパス"
        spellcheck="false"
        @input="address = ($event.target as HTMLInputElement).value"
        @keydown.enter.prevent="!$event.isComposing && navigate(address)"
        @focus="($event.target as HTMLInputElement).select()"
      />
      <div class="size">
        <button class="btn small" :class="{ set: !!pane.viewport }" title="表示サイズ（⇧⌘M で切り替え）" @click="sizeMenu = !sizeMenu">
          <Icon name="screen" :size="13" /><span class="word">{{ screenName }}</span><span v-if="zoomNote" class="zoom">{{ zoomNote }}</span>
        </button>
        <template v-if="sizeMenu">
          <div class="shade" @mousedown="sizeMenu = false" />
          <div class="size-menu" @keydown.esc="sizeMenu = false">
            <button v-for="x in SCREENS" :key="x.name" class="choice" :class="{ on: (x.view?.width ?? 0) === (pane.viewport?.width ?? 0) }" @click="setScreen(x.view)">
              <span>{{ x.name }}</span>
              <span class="dim">{{ x.view ? (x.view.height ? `${x.view.width} × ${x.view.height}` : `幅 ${x.view.width}`) : '' }}</span>
            </button>
            <form class="custom" @submit.prevent="setCustom">
              <span>幅を指定</span>
              <input v-model="customWidth" class="field" inputmode="numeric" placeholder="px" spellcheck="false" />
            </form>
          </div>
        </template>
      </div>
      <button class="btn small" :class="{ primary: selecting }" title="範囲を選んで agent に渡す (⇧⌘S)" @click="selecting ? cancelSelect() : startSelect()">
        <Icon name="pick" :size="13" /><span class="word">{{ selecting ? '選択中' : '範囲を選ぶ' }}</span>
      </button>
      <button class="btn ghost small icon" title="ブラウザで開く" :disabled="!pane.url" @click="pane.url && api.openUrl(pane.url)"><Icon name="external" :size="13" /></button>
    </div>

    <div ref="viewEl" class="view" :class="{ framed: !!frame }">
      <div class="stage" :style="stageStyle">
        <webview ref="wv" :src="initial" allowpopups />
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
          <div class="pick-hint">ドラッグで囲む ／ クリックで要素を選ぶ　<kbd>Esc</kbd> やめる</div>
        </div>
      </div>

      <div v-if="!pane.url" class="blank">
        <Icon name="web" :size="26" />
        <p>上の欄に URL を入れて Enter</p>
        <p class="hint">開発サーバーなら <code>localhost:3000</code> のように</p>
      </div>
      <div v-else-if="failed" class="blank err">
        <p>開けませんでした</p>
        <p class="hint">{{ failed }}</p>
        <button class="btn" @click="navigate(pane.url!)"><Icon name="reload" :size="13" /> もう一度</button>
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
.address {
  flex: 1;
  min-width: 60px;
  height: 24px;
  font-family: var(--mono);
  font-size: 12px;
  margin: 0 4px;
}
.btn:disabled {
  opacity: 0.3;
  cursor: default;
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
.view {
  flex: 1;
  min-height: 0;
  position: relative;
  background: #fff;
}
/* A page laid out for another screen sits on the pane like a sheet on a desk. */
.view.framed {
  background: repeating-linear-gradient(135deg, transparent 0 7px, rgba(255, 255, 255, 0.02) 7px 8px), var(--ink);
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
</style>
