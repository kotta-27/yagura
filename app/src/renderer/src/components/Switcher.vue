<script setup lang="ts">
// Finds a pane by what it is and where it is, and goes there. Agents that need the user come first.
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { PATHS } from './Icon.vue'
import { isBusy } from '../agent'
import { fuzzyScore } from '../fuzzy'
import { focusPane, KIND_NAMES, leaves, menuAction, moveToward, nextAttention, openDiff, openPreview, paneToNewTab, place, requestClose, requestCloseSpace, requestReplace, space, startRenameSpace, startRenameTab, state, tab, wantsUser, offered } from '../store'
import type { PaneType, Side } from '../store'

interface Item {
  key: string
  icon: keyof typeof PATHS
  title: string
  where: string
  mark: '' | 'waiting' | 'working' | 'unread' | 'error'
  run: () => void
  /** The shortcut that does the same, shown so it can be learned. */
  keys?: string
}

const ARROWS: Record<Side, string> = { left: '←', right: '→', up: '↑', down: '↓' }
/** Steps through the tabs of the space in view, as ⇧⌘[ ] do. */
function stepTab(n: number) {
  const s = space()
  if (s?.tabs.length) s.active = (s.active + n + s.tabs.length) % s.tabs.length
}

const MARK = { '': '', waiting: 'Needs approval', working: 'Working', unread: 'Done', error: 'Error' }
const close = () => (state.overlay = null)
const query = ref('')
const sel = ref(0)
const field = ref<HTMLInputElement>()
const list = ref<HTMLElement>()

const one = (text: string) => text.trim().split('\n')[0].slice(0, 80)

/** What can be done with the focused pane: show something else in its place, move it. */
function paneVerbs(): Item[] {
  const t = tab()
  const pane = t && state.panes[t.focus]
  if (!t || !pane) return []
  const id = pane.id
  const kinds = (['agent', 'term', 'web', 'diff', 'team', 'council'] as PaneType[])
    .filter((k) => k !== pane.type && offered(k))
    .map((k) => ({ key: `here:${k}`, icon: k, title: `Switch this pane to ${KIND_NAMES[k]}`, where: 'Action', mark: '', run: () => requestReplace(id, k) }))
  if (leaves(t.layout).length < 2) return kinds
  const SIDES: [Side, string][] = [
    ['left', 'left'],
    ['right', 'right'],
    ['up', 'up'],
    ['down', 'down'],
  ]
  return [
    ...kinds,
    ...SIDES.map(([d, name]) => ({ key: `move:${d}`, icon: 'swap', title: `Move pane ${name}`, where: 'Action', mark: '', keys: `⇧⌥⌘${ARROWS[d]}`, run: () => moveToward(d) })),
    { key: 'pane:tab', icon: 'plus', title: 'Move pane to new tab', where: 'Action', mark: '', run: () => paneToNewTab(id) },
  ]
}

const items = computed<Item[]>(() => {
  const panes: Item[] = []
  for (const s of state.spaces) {
    for (const [ti, t] of s.tabs.entries()) {
      for (const id of leaves(t.layout)) {
        const pane = state.panes[id]
        if (!pane) continue
        const agent = state.agents[id]
        // An agent is known by what it was last asked; a page by its address.
        const asked = agent ? [...agent.entries].reverse().find((e) => e.kind === 'user') : undefined
        const title =
          pane.type === 'agent'
            ? asked?.kind === 'user' && asked.text
              ? one(asked.text)
              : 'agent (nothing asked yet)'
            : pane.type === 'web'
              ? pane.url || 'Preview'
              : pane.type === 'diff'
                ? 'Changes (diff)'
                : pane.title
        const mark = !agent ? '' : agent.phase === 'waiting' ? 'waiting' : agent.phase === 'error' ? 'error' : agent.unread ? 'unread' : agent.asked && isBusy(agent) ? 'working' : ''
        panes.push({ key: id, icon: pane.type, title, where: `${s.name} › ${t.name ? t.name : `Tab ${ti + 1}`}`, mark, run: () => focusPane(id) })
      }
    }
  }
  // Those waiting for the user first, then the rest in the order of the sidebar and tabs.
  const urgent = panes.filter((p) => wantsUser(state.agents[p.key]))
  const rest = panes.filter((p) => !wantsUser(state.agents[p.key]) && p.key !== tab()?.focus)
  const here = panes.filter((p) => !wantsUser(state.agents[p.key]) && p.key === tab()?.focus)
  const spaces: Item[] = state.spaces.map((s, i) => ({ key: `space:${s.id}`, icon: 'folder', title: s.name, where: 'Space', mark: '', run: () => (state.active = i) }))
  // Actions, each with the keys that do it without ⌘K. `run` is called after the switcher closes.
  const act = (key: string, icon: Item['icon'], title: string, keys: string, run: () => unknown): Item => ({ key, icon, title, where: 'Action', mark: '', keys, run: () => void run() })
  const t = tab()
  const many = !!t && leaves(t.layout).length > 1
  const verbs: Item[] = [
    act('new:tab', 'plus', 'New tab…', '⌘T', () => (state.overlay = { type: 'chooser', place: 'tab' })),
    act('new:agent', 'agent', 'New agent tab', '⇧⌘A', () => place('agent', 'tab')),
    act('new:term', 'term', 'New terminal tab', '⇧⌘T', () => place('term', 'tab')),
    act('split:row', 'preview', 'Split right…', '⌘D', () => (state.overlay = { type: 'chooser', place: 'row' })),
    act('split:col', 'preview', 'Split down…', '⇧⌘D', () => (state.overlay = { type: 'chooser', place: 'col' })),
    act('open:web', 'web', 'Show preview on the right', '⇧⌘P', openPreview),
    act('open:diff', 'diff', 'Show changes on the right', '⇧⌘G', () => openDiff()),
    act('attention', 'agent', 'Go to the agent that needs you', '⌘J', nextAttention),
    ...(t ? [act('close:pane', 'close', 'Close pane', '⌘W', () => requestClose())] : []),
    ...(many ? [act('zoom', 'zoom', t!.zoom ? 'Restore pane' : 'Maximize pane', '⇧⌘↩', () => (t!.zoom = !t!.zoom))] : []),
    ...(many ? [act('equalize', 'zoom', 'Even out panes', '⌃⌘=', () => menuAction('equalize'))] : []),
    ...paneVerbs(),
    act('tab:next', 'forward', 'Next tab', '⇧⌘]', () => stepTab(1)),
    act('tab:prev', 'back', 'Previous tab', '⇧⌘[', () => stepTab(-1)),
    act('tab:left', 'back', 'Move tab left', '⌃⇧⌘[', () => menuAction('tab-move', -1)),
    act('tab:right', 'forward', 'Move tab right', '⌃⇧⌘]', () => menuAction('tab-move', 1)),
    act('space:next', 'forward', 'Next space', '⌃⌘]', () => menuAction('space-step', 1)),
    act('space:prev', 'back', 'Previous space', '⌃⌘[', () => menuAction('space-step', -1)),
    act('new:space', 'plus', 'New space…', '⇧⌘N', () => (state.overlay = { type: 'space' })),
    act('rename:tab', 'edit', 'Rename current tab', 'double-click', () => startRenameTab()),
    act('rename:space', 'edit', 'Rename current space', 'double-click', () => startRenameSpace(state.active)),
    act('close:space', 'close', 'Delete current space…', '', () => requestCloseSpace(state.active)),
    act('reload:web', 'reload', 'Reload preview', '⌘R', () => menuAction('reload-preview')),
    act('sidebar', 'sidebar', 'Toggle sidebar', '⌘B', () => (state.sidebarFolded = !state.sidebarFolded)),
    act('help', 'help', 'Keyboard shortcuts', '⌘/', () => menuAction('help')),
    act('settings', 'gear', 'Settings…', '⌘,', () => (state.overlay = { type: 'settings' })),
  ]
  return [...urgent, ...rest, ...here, ...spaces, ...verbs]
})

const found = computed(() => {
  const q = query.value.trim()
  if (!q) return items.value.slice(0, 40)
  const scored: { item: Item; score: number }[] = []
  for (const item of items.value) {
    // What a pane is counts most; where it is and its state can also be typed.
    const title = fuzzyScore(q, item.title)
    const around = fuzzyScore(q, `${item.where} ${MARK[item.mark]} ${item.title}`)
    if (title === null && around === null) continue
    // Between equals, a place to go beats an action that would open something new.
    const kind = item.where === 'Action' ? 0 : item.where === 'Space' ? 2 : 4
    scored.push({ item, score: Math.max(title ?? -Infinity, (around ?? -Infinity) - 3) + kind })
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 40)
    .map((x) => x.item)
})
watch(found, () => (sel.value = 0))

function go(item: Item | undefined) {
  if (!item) return
  close()
  item.run()
}

function onKey(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  const n = found.value.length
  if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) sel.value = n ? (sel.value + 1) % n : 0
  else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) sel.value = n ? (sel.value - 1 + n) % n : 0
  else if (e.key === 'Enter') go(found.value[sel.value])
  else return
  e.preventDefault()
  nextTick(() => list.value?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }))
}

onMounted(() => nextTick(() => field.value?.focus()))
</script>

<template>
  <div class="switcher">
    <input ref="field" v-model="query" class="field" placeholder="Search panes, spaces and actions" spellcheck="false" @keydown="onKey" />
    <div ref="list" class="found">
      <button v-for="(it, i) in found" :key="it.key" class="row" :class="{ on: i === sel }" @mouseenter="sel = i" @click="go(it)">
        <Icon :name="it.icon" :size="13" />
        <span class="title">{{ it.title }}</span>
        <span v-if="it.mark" class="mark" :class="it.mark">{{ MARK[it.mark] }}</span>
        <kbd v-if="it.keys" class="keys">{{ it.keys }}</kbd>
        <span v-else class="where">{{ it.where === 'Action' ? '' : it.where }}</span>
      </button>
      <p v-if="!found.length" class="none">No matches</p>
    </div>
    <p class="foot"><kbd>↑</kbd><kbd>↓</kbd> select&emsp;<kbd>Enter</kbd> go&emsp;<kbd>Esc</kbd> cancel</p>
  </div>
</template>

<style scoped>
.switcher {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.found {
  max-height: min(420px, calc(100vh - 220px));
  overflow-y: auto;
  margin: 0 -6px;
}
.row {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 5px 9px;
  text-align: left;
  border-radius: var(--radius);
  min-width: 0;
}
.row.on {
  background: var(--lift);
  box-shadow: inset 2px 0 0 var(--accent);
}
.row svg {
  flex: none;
  color: var(--dim);
}
.row.on svg {
  color: var(--accent);
}
.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}
.row.on .title {
  color: var(--bright);
}
.keys {
  flex: none;
  font-size: 11px;
}
.where {
  flex: none;
  color: var(--faint);
  font-size: 11.5px;
}
.mark {
  flex: none;
  padding: 0 6px;
  font-size: 11px;
  line-height: 17px;
  border-radius: var(--radius);
}
.mark.waiting {
  background: var(--warn);
  color: var(--on-accent);
  font-weight: 700;
}
.mark.working {
  color: var(--green);
  background: color-mix(in srgb, var(--green) 12%, transparent);
}
.mark.unread {
  color: var(--accent);
  background: var(--accent-wash);
}
.mark.error {
  color: var(--red);
  background: color-mix(in srgb, var(--red) 12%, transparent);
}
.none {
  margin: 10px 9px;
  color: var(--faint);
}
.foot {
  margin: 0;
  color: var(--faint);
  font-size: 11.5px;
}
</style>
