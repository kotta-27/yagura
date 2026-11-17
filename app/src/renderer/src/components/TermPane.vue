<script setup lang="ts">
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { findLocalUrl } from '../agent'
import { termTheme, themeById } from '../../../shared/themes'
import { fontStacks } from '../fonts'
import { closePane, flash, mayTakeFocus, state } from '../store'
import type { Pane } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const api = window.yagura
const el = ref<HTMLElement>()
let term: Terminal | undefined
let fit: FitAddon | undefined
let observer: ResizeObserver | undefined
const offs: (() => void)[] = []

onMounted(async () => {
  const host = el.value!
  const id = props.pane.id
  // xterm measures its cells when it opens; the font has to be there by then.
  await document.fonts.load(`13px 'JetBrains Mono Variable'`).catch(() => {})
  term = new Terminal({
    fontFamily: fontStacks(state.config).term,
    fontSize: 13,
    lineHeight: 1.22,
    cursorBlink: true,
    scrollback: 10000,
    macOptionIsMeta: true,
    allowProposedApi: true,
    theme: termTheme(themeById(state.config.theme)),
  })
  fit = new FitAddon()
  term.loadAddon(fit)
  term.open(host)
  // Shift+Enter as ESC CR: Claude Code and most line editors read it as a newline.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === 'keydown' && e.key === 'Enter' && e.shiftKey && !e.isComposing) {
      api.ptyWrite(id, '\x1b\r')
      return false
    }
    return true
  })
  if (host.offsetWidth > 0) fit.fit()

  // An existing shell (the window was closed and reopened) hands back what it had printed.
  const { buffer, title } = await api.ptyCreate({ id, cwd: props.pane.cwd, cols: term.cols, rows: term.rows })
  if (buffer) term.write(buffer)
  props.pane.title = title

  term.onData((data) => api.ptyWrite(id, data))
  term.onResize(({ cols, rows }) => api.ptyResize(id, cols, rows))
  offs.push(
    api.onPtyData((pid, data) => {
      if (pid !== id) return
      term?.write(data)
      const url = findLocalUrl(data)
      if (url && url !== props.pane.localUrl) {
        props.pane.localUrl = url
        flash(`Found ${url} — use Preview to show it on the right`)
      }
    }),
    api.onPtyTitle((pid, title) => pid === id && (props.pane.title = title)),
    api.onPtyExit((pid) => pid === id && closePane(id)),
  )

  // Selecting copies, as in the system's terminal; a selection from before the press doesn't.
  let selected = false
  term.onSelectionChange(() => (selected = true))
  host.addEventListener('mousedown', () => (selected = false))
  const released = () => {
    if (selected && term?.hasSelection()) navigator.clipboard.writeText(term.getSelection()).then(() => flash('Copied'), () => {})
    selected = false
  }
  window.addEventListener('mouseup', released)
  offs.push(() => window.removeEventListener('mouseup', released))

  observer = new ResizeObserver(() => {
    // Hidden tabs have no size; fitting then would shrink the shell to nothing.
    if (host.offsetWidth > 0 && host.offsetHeight > 0) fit?.fit()
  })
  observer.observe(host)
  if (props.focused) term.focus()
})

// After the frame is drawn: a tab just shown is still hidden when this runs, and a hidden
// terminal can't take the focus.
watch(
  () => [props.focused, state.overlay] as const,
  ([focused, overlay]) => focused && !overlay && nextTick(() => requestAnimationFrame(() => props.focused && mayTakeFocus() && term?.focus())),
)

watch(
  () => state.config.theme,
  (id) => term && (term.options.theme = termTheme(themeById(id))),
)

// Another font has other cells: the shell is told its new size.
watch(
  () => state.config.font_mono,
  () => {
    if (!term) return
    term.options.fontFamily = fontStacks(state.config).term
    if (el.value && el.value.offsetWidth > 0) fit?.fit()
  },
)

onBeforeUnmount(() => {
  observer?.disconnect()
  offs.forEach((off) => off())
  term?.dispose()
})
</script>

<template>
  <div ref="el" class="term" />
</template>

<style scoped>
.term {
  position: absolute;
  inset: 0;
  background: var(--ground);
}
</style>
