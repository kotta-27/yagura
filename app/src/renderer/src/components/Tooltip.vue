<script setup lang="ts">
// Tooltips for every `title` in the app, drawn in the app's own style.
// Templates keep writing `title`; while the pointer is on an element its title is held
// aside (so the system's tooltip stays away) and shown here, hung from the element by
// anchor positioning. Keyboard focus shows it too, leaving the title in place.
import { onMounted, onUnmounted, ref } from 'vue'

const SHOW_AFTER = 450 // ms of hover before a tip appears
const WARM_FOR = 400 // ms after a tip goes in which the next one appears at once

const tip = ref<HTMLElement>()
const text = ref('')

let el: HTMLElement | null = null // what the tip is (or will be) for
let held = false // el's title is held aside (pointer hover) rather than left on it (focus)
let timer = 0
let watchGone = 0
let hiddenAt = 0
let emptied = 0
const watch = new MutationObserver(() => {
  // The title changed while it was showing (a live gauge, a running agent): follow it.
  // (Holding it aside is a change too; that one leaves no title to read.)
  if (!el?.hasAttribute('title')) return
  const t = el.getAttribute('title') ?? ''
  text.value = t
  if (held) hold(el)
  if (!t.trim()) hide()
})

function hold(target: HTMLElement) {
  const t = target.getAttribute('title')
  if (t == null) return
  target.dataset.tip = t
  target.setAttribute('aria-description', t)
  target.removeAttribute('title')
}

function release() {
  if (!el) return
  watch.disconnect()
  if (held && el.dataset.tip != null) {
    if (!el.hasAttribute('title')) el.setAttribute('title', el.dataset.tip)
    delete el.dataset.tip
    el.removeAttribute('aria-description')
  }
  el = null
  held = false
}

function show() {
  if (!el?.isConnected || !text.value || !tip.value) return
  if (tip.value.matches(':popover-open')) tip.value.hidePopover()
  tip.value.showPopover({ source: el })
  clearInterval(watchGone)
  // An element can go (or move under a still pointer) without any pointer event.
  watchGone = window.setInterval(() => {
    if (!el?.isConnected) hide()
  }, 250)
}

function hide() {
  clearTimeout(timer)
  clearInterval(watchGone)
  if (tip.value?.matches(':popover-open')) {
    tip.value.hidePopover()
    hiddenAt = Date.now()
    // Once it has faded: no words left behind in the page for a search to find.
    clearTimeout(emptied)
    emptied = window.setTimeout(() => !tip.value?.matches(':popover-open') && (text.value = ''), 200)
  }
  release()
}

function start(target: HTMLElement, byPointer: boolean) {
  if (target === el) return
  const warm = tip.value?.matches(':popover-open') || Date.now() - hiddenAt < WARM_FOR
  hide()
  const t = target.getAttribute('title') ?? target.dataset.tip ?? ''
  if (!t.trim()) return
  el = target
  held = byPointer
  text.value = t
  if (held) hold(target)
  watch.observe(target, { attributes: true, attributeFilter: ['title'] })
  if (warm) show()
  else timer = window.setTimeout(show, SHOW_AFTER)
}

const titled = (n: EventTarget | null) => (n instanceof Element ? (n.closest('[title], [data-tip]') as HTMLElement | null) : null)

function onOver(e: PointerEvent) {
  if (e.buttons) return // not while dragging
  const target = titled(e.target)
  if (target) start(target, true)
  else if (el) hide()
}

function onOut(e: PointerEvent) {
  if (el && held && !(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) hide()
}

function onFocus(e: FocusEvent) {
  const target = titled(e.target)
  if (target && target === e.target && target.matches(':focus-visible')) start(target, false)
}

function onBlur(e: FocusEvent) {
  if (el && !held && e.target === el) hide()
}

const quiet = () => hide()

onMounted(() => {
  document.addEventListener('pointerover', onOver, true)
  document.addEventListener('pointerout', onOut, true)
  document.addEventListener('focusin', onFocus, true)
  document.addEventListener('focusout', onBlur, true)
  for (const t of ['pointerdown', 'wheel', 'keydown'] as const) document.addEventListener(t, quiet, true)
  window.addEventListener('blur', quiet)
})

onUnmounted(() => {
  hide()
  document.removeEventListener('pointerover', onOver, true)
  document.removeEventListener('pointerout', onOut, true)
  document.removeEventListener('focusin', onFocus, true)
  document.removeEventListener('focusout', onBlur, true)
  for (const t of ['pointerdown', 'wheel', 'keydown'] as const) document.removeEventListener(t, quiet, true)
  window.removeEventListener('blur', quiet)
})
</script>

<template>
  <div ref="tip" popover="hint" class="tip" role="tooltip">{{ text }}</div>
</template>

<style scoped>
.tip {
  /* Under its element, centred on it, kept inside the window; above it when there is no room. */
  position-area: block-end span-all;
  justify-self: anchor-center;
  position-try-fallbacks: flip-block;
  margin: 6px 8px;
  max-width: min(360px, calc(100vw - 16px));
  max-height: 40vh;
  overflow: hidden;
  padding: 3px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  color: var(--bright);
  font-size: 11.5px;
  line-height: 1.55;
  white-space: pre-line;
  overflow-wrap: anywhere;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
  pointer-events: none;
  opacity: 1;
  transition: opacity 0.1s, overlay 0.1s allow-discrete, display 0.1s allow-discrete;
}
@starting-style {
  .tip:popover-open {
    opacity: 0;
  }
}
.tip:not(:popover-open) {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .tip {
    transition: none;
  }
}
</style>
