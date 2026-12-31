<script setup lang="ts">
// Dialogs over the window: what to open, a new space, settings, keys, a picture, a question.
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import Icon from './Icon.vue'
import Toggle from './Toggle.vue'
import Switcher from './Switcher.vue'
import ThemePicker from './ThemePicker.vue'
import FontPicker from './FontPicker.vue'
import { isLocalModel, PERMISSION_INFO, PERMISSION_MODES, permissionName } from '../agent'
import { applyFonts, createSpace, place, saveConfig, space, state, tilde, untilde, offered } from '../store'
import { installedFonts } from '../fonts'
import { MAC, playDone, TONES } from '../sound'
import type { PaneType } from '../store'

const api = window.yagura
/** The one <dialog>: opened as modal while there is an overlay, so the browser keeps focus in it and closes it on Esc or a click outside. */
const dialog = ref<HTMLDialogElement>()
const close = () => (state.overlay = null)
/** What the dialog shows: the overlay, kept through its closing so the box does not empty while it fades. */
const shown = ref(state.overlay)

const KINDS: { key: string; type: PaneType; name: string; desc: string }[] = [
  { key: 'a', type: 'agent', name: 'Agent', desc: 'Work with Claude in a conversation' },
  { key: 's', type: 'term', name: 'Terminal', desc: 'A shell (run claude here for the real Claude Code)' },
  { key: 'w', type: 'web', name: 'Preview', desc: 'Show a page, select an area and give instructions' },
  { key: 'd', type: 'diff', name: 'Changes', desc: 'Read the diff, comment on lines and send them to an agent' },
  { key: 'c', type: 'council', name: 'Council', desc: 'Put a question to three members with a stance each, and see where they part' },
  { key: 'm', type: 'team', name: 'Team', desc: "See what this space's agents are doing, and where they overlap" },
]
const chooserTitle = computed(() => {
  const o = state.overlay
  if (o?.type !== 'chooser') return ''
  return o.place === 'tab' ? 'New tab' : o.place === 'row' ? 'Split right' : 'Split down'
})
function choose(type: PaneType) {
  const o = state.overlay
  if (o?.type !== 'chooser') return
  close()
  place(type, o.place)
}

// ── new space ───────────────────────────────────────────────
const form = reactive({ name: '', dir: '', worktree: false, error: '' })
const nameInput = ref<HTMLInputElement>()
const slug = computed(() => form.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''))

async function pickDir() {
  const d = await api.pickDir(untilde(form.dir))
  if (d) form.dir = tilde(d)
}
// One at a time: a second Enter while the first is still checking would make two spaces.
const busy = ref(false)
async function submitSpace() {
  if (busy.value) return
  busy.value = true
  try {
    await makeSpace()
  } finally {
    busy.value = false
  }
}
async function makeSpace() {
  const dir = untilde(form.dir.trim())
  form.error = ''
  if (!(await api.dirExists(dir))) return void (form.error = `Folder not found: ${form.dir}`)
  if (form.worktree) {
    if (!slug.value) return void (form.error = 'A worktree needs an alphanumeric name')
    const r = await api.gitWorktree(dir, slug.value)
    if (r.error) return void (form.error = r.error)
    close()
    return createSpace(form.name.trim(), r.path, r.branch, null)
  }
  close()
  await createSpace(form.name.trim() || null, dir, null, null)
}

// ── keys ────────────────────────────────────────────────────
const SHORTCUTS: [string, string][] = [
  ['⌘T', 'New tab (choose a kind)'],
  ['⇧⌘A  ⇧⌘T', 'Open an agent / terminal tab right away'],
  ['⌘D  ⇧⌘D', 'Split right / down'],
  ['⌘W', 'Close pane'],
  ['⌥⌘←→↑↓', 'Move between panes'],
  ['⇧⌥⌘←→↑↓', 'Move pane in that direction (swaps with its neighbor, or goes to the edge)'],
  ['⌃⌘←→↑↓  ⌃⌘=', 'Resize pane / even out panes (double-click a divider: half and half)'],
  ['⇧⌘↩', 'Maximize / restore pane'],
  ['⌘1–8  ⌘9  ⇧⌘[ ]', 'Go to tab / last tab / previous / next'],
  ['⌃⇧⌘[ ]', 'Move tab left / right (or drag it)'],
  ['⌃⌘1–9  ⌃⌘[ ]', 'Go to space / previous / next'],
  ['⇧⌘N', 'New space'],
  ['⇧⌘P', 'Open preview on the right'],
  ['⇧⌘S', 'Select an area in the preview and send it to an agent'],
  ['⇧⌘M', 'Switch preview size (phone / tablet / desktop)'],
  ['⌘R  ⌘[ ]  ⌘L', 'Preview: reload / back, forward / address'],
  ['⇧⌘G', 'Open Changes (diff) on the right'],
  ['⌘K', 'Find and go to panes, spaces and actions'],
  ['⌘J', 'Go to the agent that needs you (approval or done)'],
  ['⌘B', 'Toggle sidebar'],
  ['⌘+  ⌘-  ⌘0', 'Zoom in / Zoom out / Reset zoom'],
  ['⌘,', 'Settings'],
  ['⌘/', 'This list'],
]
const AGENT_KEYS: [string, string][] = [
  ['Enter  ⇧Enter', 'Send / new line'],
  ['/', 'Commands (/model, /compact, …)'],
  ['y a n e', 'Approve / always allow (press twice) / deny / deny with a reason — with the input empty'],
  ['⇧Tab', 'Switch permission mode'],
  ['Esc', 'Interrupt'],
  ['⌘V  Drop', 'Attach an image'],
  ['@', 'Complete and insert a file name'],
  ['→  Tab', 'Take the suggested next message (shown faintly in the empty input)'],
]

function onKey(e: KeyboardEvent) {
  const o = state.overlay
  if (!o || e.isComposing || ['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) return
  // An open drop-down list takes its own keys (Esc closes the list, not the dialog). Its
  // options have the focus then, not the <select>.
  if (document.querySelector('select:open')) return
  if (e.key === 'Escape') {
    e.stopPropagation()
    return close()
  }
  // The switcher has its own field and reads its own keys.
  if (o.type === 'switcher') return
  // While a dialog is open, keys do not reach the panes behind it.
  if (!(e.metaKey || e.ctrlKey)) e.stopPropagation()
  // A focused button answers Enter itself: on Cancel it cancels, on a kind it opens that kind.
  if (e.key === 'Enter' && (e.target as HTMLElement).closest?.('button')) return
  const typing = (e.target as HTMLElement).tagName === 'INPUT'
  if (o.type === 'chooser' && !typing) {
    const kind = e.key === 'Enter' ? KINDS.find((k) => k.type === (state.config.new_tab === 'shell' ? 'term' : state.config.new_tab)) ?? KINDS[0] : KINDS.find((k) => k.key === e.key && offered(k.type))
    if (kind) {
      e.preventDefault()
      choose(kind.type)
    }
  } else if (o.type === 'confirm') {
    // Handled here, not by the focused button as well.
    if (e.key === 'y' || e.key === 'Enter') {
      e.preventDefault()
      close()
      o.run()
    } else if (e.key === 'n') {
      e.preventDefault()
      close()
    }
  } else if (o.type === 'image') {
    close()
  } else if (o.type === 'help') {
    // Any key closes it, but for the ones that scroll a list taller than the window.
    const scrolls = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab'].includes(e.key)
    if (!scrolls && !e.metaKey) close()
  }
}

// A dialog takes the keyboard while it is open (a page or a shell would keep it otherwise).
watch(
  () => state.overlay,
  (o) => {
    const d = dialog.value
    if (!o) {
      if (d?.open) d.close()
      return
    }
    shown.value = o
    if (d && !d.open) d.showModal()
    if (o.type === 'space') {
      Object.assign(form, { name: '', dir: tilde(space()?.cwd ?? state.home), worktree: false, error: '' })
      nextTick(() => nameInput.value?.focus())
    } else if (o.type !== 'switcher') {
      nextTick(() => dialog.value?.focus())
    }
  },
  { immediate: true, flush: 'post' },
)
/** Closed by the browser (Esc, a click outside): the overlay goes with it. */
function onClosed() {
  if (state.overlay) close()
}
/** The dialog's name, for screen readers. */
const label = computed(() => {
  const o = shown.value
  if (!o) return ''
  if (o.type === 'chooser') return chooserTitle.value
  if (o.type === 'confirm') return o.title
  if (o.type === 'image') return o.label
  return { space: 'New space', settings: 'Settings', help: 'Keyboard shortcuts', switcher: 'Go to' }[o.type] ?? ''
})

// Keys are heard on the window, wherever the focus happens to be.
onMounted(() => window.addEventListener('keydown', onKey, true))
onUnmounted(() => window.removeEventListener('keydown', onKey, true))

const models = computed(() => (state.models.length ? state.models : [{ value: 'default', displayName: 'Default (recommended)' }]))
/** This machine's own models; the one chosen stays listed while Ollama is not running. */
const localModels = computed(() => {
  const chosen = state.config.agent.model
  if (!isLocalModel(chosen) || state.localModels.some((m) => m.value === chosen)) return state.localModels
  return [...state.localModels, { value: chosen, displayName: `${chosen.slice(chosen.indexOf(':') + 1)} (not available)`, description: '' }]
})

// The sound when an agent finishes: off, one of the app's tones, or a macOS sound. Picking one plays it.
const macSounds = ref<string[]>([])
watch(
  () => shown.value?.type === 'settings',
  async (open) => open && (macSounds.value = await api.systemSounds()),
  { immediate: true },
)
// The fonts: the interface's, and the one for code and terminals, from those installed. Picking one applies it.
const fonts = ref<{ all: string[]; mono: string[] } | null>(null)
watch(
  () => shown.value?.type === 'settings',
  async (open) => open && !fonts.value && (fonts.value = await installedFonts()),
  { immediate: true },
)
function fontChoice(key: 'font_ui' | 'font_mono') {
  return computed({
    get: () => state.config[key] ?? '',
    set: (v: string) => {
      if (v) state.config[key] = v
      else delete state.config[key]
      applyFonts()
      saveConfig()
    },
  })
}
const fontUi = fontChoice('font_ui')
const fontMono = fontChoice('font_mono')

const sound = computed({
  get: () => (state.config.sound === false ? 'off' : (state.config.chime ?? TONES[0].id)),
  set: (v: string) => {
    state.config.sound = v !== 'off'
    if (v !== 'off') state.config.chime = v
    saveConfig()
    if (v !== 'off') playDone(true, v)
  },
})
</script>

<template>
  <!-- Always here; opened with showModal() while there is an overlay. -->
  <dialog
    ref="dialog"
    :class="shown?.type === 'image' ? 'lightbox' : ['dialog', `is-${shown?.type}`]"
    closedby="any"
    tabindex="-1"
    :aria-label="label"
    @close="onClosed"
  >
    <template v-if="shown">
      <!-- a picture, large -->
      <figure v-if="shown.type === 'image'" @click="close">
        <img :src="shown.src" alt="" />
        <figcaption>{{ shown.label }}</figcaption>
      </figure>

      <template v-else>
        <Switcher v-if="shown.type === 'switcher'" />
        <template v-else-if="shown.type === 'chooser'">
          <h2>{{ chooserTitle }}</h2>
          <button v-for="k in KINDS.filter((x) => offered(x.type))" :key="k.key" class="kind" @click="choose(k.type)">
            <kbd>{{ k.key }}</kbd>
            <Icon :name="k.type" :size="16" />
            <span class="name">{{ k.name }}</span>
            <span class="desc">{{ k.desc }}</span>
          </button>
          <p class="foot"><kbd>Enter</kbd> default ({{ state.config.new_tab === 'shell' || state.config.new_tab === 'term' ? 'terminal' : state.config.new_tab === 'web' ? 'preview' : state.config.new_tab }})&emsp;<kbd>Esc</kbd> cancel</p>
        </template>

        <template v-else-if="shown.type === 'space'">
          <h2>New space</h2>
          <form @submit.prevent="submitSpace">
            <label>Name<input ref="nameInput" v-model="form.name" class="field" placeholder="Defaults to the folder name" spellcheck="false" /></label>
            <label>
              Location
              <span class="with-button">
                <input v-model="form.dir" class="field" spellcheck="false" />
                <button type="button" class="btn icon" title="Choose folder" @click="pickDir"><Icon name="folder" :size="13" /></button>
              </span>
            </label>
            <label class="check">
              <Toggle v-model="form.worktree" />
              Create a git worktree and use it as the location
              <span v-if="form.worktree" class="branch">{{ slug ? `→ yagura/${slug}` : 'needs a name with letters or digits (a–z, 0–9)' }}</span>
            </label>
            <p v-if="form.error" class="error" role="alert">{{ form.error }}</p>
            <div class="actions">
              <button type="button" class="btn ghost" @click="close">Cancel</button>
              <button type="submit" class="btn primary" :disabled="busy || !form.dir.trim() || (form.worktree && !slug)">Create</button>
            </div>
          </form>
        </template>

        <template v-else-if="shown.type === 'settings'">
          <h2>Settings</h2>
          <div class="settings">
            <label>
              New tab opens (when you press Enter)
              <select v-model="state.config.new_tab" class="field" @change="saveConfig">
                <option value="agent">Agent</option>
                <option value="shell">Terminal</option>
                <option value="web">Preview</option>
              </select>
            </label>
            <label>
              Agent model
              <select v-model="state.config.agent.model" class="field" @change="saveConfig">
                <option v-for="m in models" :key="m.value" :value="m.value">{{ m.displayName }}</option>
                <optgroup v-if="localModels.length" label="Local (Ollama)">
                  <option v-for="m in localModels" :key="m.value" :value="m.value">{{ m.displayName }}</option>
                </optgroup>
              </select>
            </label>
            <label>
              Permission mode
              <select v-model="state.config.agent.mode" class="field" @change="saveConfig">
                <option v-for="m in PERMISSION_MODES" :key="m" :value="m" :title="PERMISSION_INFO[m]?.desc">{{ permissionName(m) }}</option>
              </select>
            </label>
            <label>
              Sound when an agent finishes
              <select v-model="sound" class="field">
                <option value="off">Off</option>
                <optgroup label="yagura">
                  <option v-for="t in TONES" :key="t.id" :value="t.id">{{ t.name }}</option>
                </optgroup>
                <optgroup v-if="macSounds.length" label="macOS">
                  <option v-for="n in macSounds" :key="n" :value="MAC + n">{{ n }}</option>
                </optgroup>
              </select>
            </label>
            <label class="check"><Toggle :model-value="state.showCost" @change="(on) => ((state.showCost = state.config.show_cost = on), saveConfig())" /> Show cost at API rates</label>
            <label class="check"><Toggle :model-value="state.config.notify !== false" @change="(on) => ((state.config.notify = on), saveConfig())" /> Notify when an agent is done or waiting for approval while you're in another app</label>
            <ThemePicker />
            <div class="fonts">
              <FontPicker v-model="fontUi" label="Interface font" kind="ui" :fonts="fonts?.all ?? []" />
              <FontPicker v-model="fontMono" label="Code and terminal font" kind="mono" :fonts="fonts?.mono ?? []" />
            </div>
            <p v-if="fonts && !fonts.all.length" class="foot">Couldn't read the installed fonts</p>
          </div>
          <p class="foot">Changes are saved right away and apply to newly opened agents</p>
          <div class="actions"><button class="btn primary" @click="close">Close</button></div>
        </template>

        <template v-else-if="shown.type === 'help'">
          <h2>Keyboard shortcuts</h2>
          <dl>
            <template v-for="[k, d] in SHORTCUTS" :key="k"><dt><kbd>{{ k }}</kbd></dt><dd>{{ d }}</dd></template>
          </dl>
          <h3>Agent input</h3>
          <dl>
            <template v-for="[k, d] in AGENT_KEYS" :key="k"><dt><kbd>{{ k }}</kbd></dt><dd>{{ d }}</dd></template>
          </dl>
        </template>

        <template v-else-if="shown.type === 'confirm'">
          <h2>{{ shown.title }}</h2>
          <p class="detail">{{ shown.detail }}</p>
          <div class="actions">
            <button class="btn ghost" @click="close">Cancel</button>
            <button class="btn primary" @click="(shown as any).run(), close()"><kbd>y</kbd> {{ shown.yes }}</button>
          </div>
        </template>
      </template>
    </template>
  </dialog>
</template>

<style scoped>
/* The <dialog> in the top layer, its ::backdrop the veil over the window. Fades out as it closes. */
dialog {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  transition:
    opacity 0.14s,
    display 0.14s allow-discrete,
    overlay 0.14s allow-discrete;
}
/* Closed means gone, whatever the box's own display: an invisible dialog must not keep taking
   clicks (a theme card behind the closed settings once changed the theme). While it fades,
   it takes none either. */
dialog:not([open]) {
  display: none;
  opacity: 0;
  pointer-events: none;
}
dialog::backdrop {
  background: rgba(6, 7, 9, 0.5);
  backdrop-filter: blur(2px);
  transition:
    background-color 0.14s,
    backdrop-filter 0.14s,
    display 0.14s allow-discrete,
    overlay 0.14s allow-discrete;
}
dialog:not([open])::backdrop {
  background: transparent;
  backdrop-filter: none;
}
@starting-style {
  dialog[open]::backdrop {
    background: transparent;
    backdrop-filter: none;
  }
}
.dialog {
  width: 460px;
  max-width: calc(100vw - 40px);
  max-height: calc(100vh - 60px);
  overflow: auto;
  padding: 18px 20px 16px;
  border: 1px solid var(--line-strong);
  border-top: 2px solid var(--accent);
  border-radius: var(--radius);
  background: var(--raised);
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.6), 0 -8px 40px rgba(var(--accent-rgb), 0.08);
  outline: none;
  animation: rise 0.16s ease-out;
}
.dialog.is-help {
  width: 560px;
}
.dialog.is-settings {
  width: 720px;
}
.dialog.is-switcher {
  width: 620px;
  margin: 12vh auto auto;
  padding: 12px 14px 10px;
}
h2 {
  margin: 0 0 12px;
  font-size: 14px;
  color: var(--bright);
}
h3 {
  margin: 14px 0 8px;
  font-size: 11.5px;
  color: var(--faint);
  letter-spacing: 0.12em;
}
.kind {
  display: grid;
  grid-template-columns: 26px 22px 104px 1fr;
  align-items: center;
  gap: 4px;
  width: 100%;
  text-align: left;
  padding: 9px 10px;
  border-radius: var(--radius);
  border: 1px solid transparent;
  color: var(--text);
}
.kind:hover {
  background: var(--lift);
  border-color: var(--accent-deep);
}
.kind svg {
  color: var(--accent);
}
.kind .name {
  font-weight: 700;
  color: var(--bright);
}
.kind .desc {
  color: var(--dim);
  font-size: 12px;
}
.fonts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.foot {
  margin: 12px 0 0;
  color: var(--faint);
  font-size: 11.5px;
}
form,
.settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--dim);
  font-size: 12px;
}
.with-button {
  display: flex;
  gap: 6px;
}
.with-button .btn {
  height: 28px;
  width: 30px;
}
.check {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  color: var(--text);
}
.branch {
  font-family: var(--mono);
  color: var(--accent);
}
.error {
  margin: 0;
  color: var(--red);
  font-size: 12px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}
.actions kbd {
  background: rgba(0, 0, 0, 0.18);
  border-color: rgba(0, 0, 0, 0.25);
  color: inherit;
}
.detail {
  margin: 0;
  color: var(--dim);
}
dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 16px;
  margin: 0;
  align-items: baseline;
}
dt,
dd {
  margin: 0;
}
dd {
  color: var(--dim);
  font-size: 12.5px;
}
.lightbox {
  max-width: none;
  max-height: none;
  overflow: visible;
  outline: none;
  animation: rise 0.16s ease-out;
}
.lightbox figure {
  margin: 0;
  display: grid;
  justify-items: center;
  gap: 8px;
}
.lightbox img {
  max-width: calc(100vw - 80px);
  max-height: calc(100vh - 110px);
  border-radius: var(--radius);
  border: 1px solid var(--line-strong);
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.7);
  background: repeating-conic-gradient(var(--lift) 0% 25%, var(--ground) 0% 50%) 50% / 16px 16px;
}
.lightbox figcaption {
  color: var(--dim);
  font-size: 12px;
  font-family: var(--mono);
}
</style>
