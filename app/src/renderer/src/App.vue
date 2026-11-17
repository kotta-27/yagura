<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import Overlays from './components/Overlays.vue'
import PaneLayer from './components/PaneLayer.vue'
import Sidebar from './components/Sidebar.vue'
import StatusBar from './components/StatusBar.vue'
import TabBar from './components/TabBar.vue'
import Tooltip from './components/Tooltip.vue'
import GhCard from './components/GhCard.vue'
import { flash, focusToward, focusedPane, moveToward, focusPane, leaves, menuAction, nextAttention, nextScreen, openDiff, openPreview, place, requestClose, space, state, tab } from './store'
import type { Dir, PaneType, Side } from './store'

let off: (() => void) | undefined

function onMenu(action: string, arg: unknown) {
  const s = space()
  const t = tab()
  switch (action) {
    case 'new-tab':
      state.overlay = { type: 'chooser', place: 'tab' }
      break
    case 'new':
      place(arg as PaneType, 'tab')
      break
    case 'new-space':
      state.overlay = { type: 'space' }
      break
    case 'close-pane':
      requestClose()
      break
    case 'split':
      if (t) state.overlay = { type: 'chooser', place: arg as Dir }
      break
    case 'zoom':
      if (t) t.zoom = !t.zoom
      break
    case 'preview':
      openPreview()
      break
    case 'diff':
      openDiff()
      break
    case 'sidebar':
      state.sidebarFolded = !state.sidebarFolded
      break
    case 'attention':
      nextAttention()
      break
    case 'switcher':
      state.overlay = state.overlay?.type === 'switcher' ? null : { type: 'switcher' }
      break
    case 'select': {
      // The focused page, or else the first one in this tab.
      const pane = focusedPane()?.type === 'web' ? focusedPane() : t && leaves(t.layout).map((id) => state.panes[id]).find((p) => p.type === 'web')
      if (pane) {
        focusPane(pane.id)
        pane.selectTick = (pane.selectTick ?? 0) + 1
      }
      break
    }
    case 'viewport': {
      const pane = focusedPane()?.type === 'web' ? focusedPane() : t && leaves(t.layout).map((id) => state.panes[id]).find((p) => p.type === 'web')
      if (pane) nextScreen(pane)
      break
    }
    case 'focus':
      focusToward(arg as Side)
      break
    case 'move':
      moveToward(arg as Side)
      break
    case 'tab-step':
      if (s?.tabs.length) s.active = (s.active + (arg as number) + s.tabs.length) % s.tabs.length
      break
    case 'tab': {
      // ⌘9 is the last tab, however many there are (as in a browser).
      const i = arg === 8 && s ? s.tabs.length - 1 : (arg as number)
      if (s && i < s.tabs.length) s.active = i
      break
    }
    case 'settings':
      state.overlay = { type: 'settings' }
      break
    default:
      menuAction(action, arg)
  }
}

// Text is copied as soon as it is selected with the pointer, as in a terminal. Only a
// selection made since the press counts: a click elsewhere must not copy an old one over
// what was copied since. Editable fields keep their selections to themselves.
let selected = false
const pressed = () => (selected = false)
const changed = () => (selected = true)
function released() {
  const was = selected
  selected = false
  const a = document.activeElement
  if (!was || a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || (a instanceof HTMLElement && a.isContentEditable)) return
  const text = getSelection()?.toString()
  if (text?.trim()) navigator.clipboard.writeText(text).then(() => flash('Copied'), () => {})
}

onMounted(() => {
  off = window.yagura.onMenu(onMenu)
  document.addEventListener('mousedown', pressed, true)
  document.addEventListener('selectionchange', changed)
  document.addEventListener('mouseup', released)
})
onUnmounted(() => {
  off?.()
  document.removeEventListener('mousedown', pressed, true)
  document.removeEventListener('selectionchange', changed)
  document.removeEventListener('mouseup', released)
})

const toast = computed(() => (state.flash && state.now - state.flash.at < (state.flash.error ? 12000 : 4500) ? state.flash : null))
</script>

<template>
  <div class="app" :class="{ folded: state.sidebarFolded }">
    <Sidebar />
    <main>
      <TabBar />
      <PaneLayer />
      <StatusBar />
    </main>
    <Overlays />
    <Tooltip />
    <GhCard />
    <Transition name="toast">
      <div v-if="toast" class="toast" :class="{ error: toast.error }" :role="toast.error ? 'alert' : 'status'" @click="state.flash = null">{{ toast.text }}</div>
    </Transition>
  </div>
</template>

<style scoped>
.app {
  height: 100%;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
  /* The sidebar folds to a rail; the panes take the room as it goes. */
  transition: grid-template-columns 0.26s cubic-bezier(0.3, 0.75, 0.2, 1);
}
.app.folded {
  grid-template-columns: 56px minmax(0, 1fr);
}
@media (prefers-reduced-motion: reduce) {
  .app {
    transition: none;
  }
}
main {
  min-width: 0;
  display: grid;
  grid-template-rows: 40px minmax(0, 1fr) 26px;
  background: var(--ground);
}
.toast {
  position: fixed;
  right: 14px;
  bottom: 38px;
  z-index: 60;
  max-width: 520px;
  padding: 8px 14px;
  border-radius: var(--radius);
  background: var(--lift);
  border: 1px solid var(--accent-deep);
  color: var(--bright);
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.5);
}
.toast.error {
  border-color: var(--red);
  color: var(--red);
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
