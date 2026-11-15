<script setup lang="ts">
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { findLocalUrl } from '../agent'
import { closePane, flash, state } from '../store'
import type { Pane } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const api = window.yagura
const el = ref<HTMLElement>()
let term: Terminal | undefined
let fit: FitAddon | undefined
let observer: ResizeObserver | undefined
const offs: (() => void)[] = []

const FONT = "'JetBrains Mono Variable', 'Zen Kaku Gothic New', Menlo, monospace"

onMounted(async () => {
  const host = el.value!
  const id = props.pane.id
  // xterm measures its cells when it opens; the font has to be there by then.
  await document.fonts.load(`13px 'JetBrains Mono Variable'`).catch(() => {})
  term = new Terminal({
    fontFamily: FONT,
    fontSize: 13,
    lineHeight: 1.22,
    cursorBlink: true,
    scrollback: 10000,
    macOptionIsMeta: true,
    allowProposedApi: true,
    theme: {
      background: '#151930',
      foreground: '#d9ddf2',
      cursor: '#a9b8ff',
      cursorAccent: '#151930',
      selectionBackground: 'rgba(var(--accent-rgb), 0.3)',
      black: '#232849',
      red: '#f29a9a',
      green: '#7dd3c0',
      yellow: '#f2c078',
      blue: '#8fc7ff',
      magenta: '#c4a8ff',
      cyan: '#7fd4e0',
      white: '#d9ddf2',
      brightBlack: '#5f678f',
      brightRed: '#f7b8b8',
      brightGreen: '#a8e6d8',
      brightYellow: '#f7d9a8',
      brightBlue: '#b5d9ff',
      brightMagenta: '#dcc2ff',
      brightCyan: '#8fe3e3',
      brightWhite: '#f1f3ff',
    },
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

  observer = new ResizeObserver(() => {
    // Hidden tabs have no size; fitting then would shrink the shell to nothing.
    if (host.offsetWidth > 0 && host.offsetHeight > 0) fit?.fit()
  })
  observer.observe(host)
  if (props.focused) term.focus()
})

watch(
  () => [props.focused, state.overlay] as const,
  ([focused, overlay]) => focused && !overlay && term?.focus(),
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
