<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { isBusy } from '../agent'
import { leaves, renameTab, requestCloseTab, space, startRenameTab, state, tilde } from '../store'
import type { Tab } from '../store'

const s = space

// More tabs than fit: they narrow first, then the strip scrolls, and the open tab is kept in view.
const strip = ref<HTMLElement>()
watch(
  () => [state.active, s()?.active, s()?.tabs.length],
  () => nextTick(() => strip.value?.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })),
  { immediate: true },
)
// ── reordering by dragging ──────────────────────────────────

const dragFrom = ref<number | null>(null)
/** Where the dragged tab would go: before the tab of this index (the count: at the end). */
const dropAt = ref<number | null>(null)
function startTabDrag(e: DragEvent, i: number) {
  dragFrom.value = i
  e.dataTransfer?.setData('text/x-yagura-tab', String(i))
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function overTab(e: DragEvent, i: number) {
  if (dragFrom.value === null) return
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
  dropAt.value = e.clientX < box.left + box.width / 2 ? i : i + 1
}
function dropTab() {
  const sp = s()
  const from = dragFrom.value
  const at = dropAt.value
  if (sp && from !== null && at !== null) {
    const to = at > from ? at - 1 : at
    if (to !== from) {
      const open = sp.tabs[sp.active]
      const [moved] = sp.tabs.splice(from, 1)
      sp.tabs.splice(to, 0, moved)
      sp.active = sp.tabs.indexOf(open)
    }
  }
  endTabDrag()
}
function endTabDrag() {
  dragFrom.value = null
  dropAt.value = null
}

/** An up-and-down wheel moves along the strip. */
function onWheel(e: WheelEvent) {
  if (!strip.value || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
  strip.value.scrollLeft += e.deltaY
}

function look(t: Tab) {
  const pane = state.panes[t.focus]
  const ids = leaves(t.layout)
  const agents = ids.map((id) => state.agents[id]).filter(Boolean)
  return {
    type: pane?.type ?? 'term',
    title: t.name || pane?.title || pane?.type || '',
    more: ids.length - 1,
    waiting: agents.some((a) => a.phase === 'waiting'),
    working: agents.some((a) => a.asked && isBusy(a)),
    unread: agents.some((a) => a.unread),
  }
}

const closeTab = requestCloseTab

// ── renaming a tab ──────────────────────────────────────────

const draft = ref('')
watch(
  () => state.renamingTab,
  (id) => (draft.value = state.spaces.flatMap((x) => x.tabs).find((t) => t.id === id)?.name ?? ''),
)
/** Takes the name as typed (none: the pane's own again), or leaves it as it was. */
function endRename(keep: boolean) {
  const id = state.renamingTab
  if (!id) return
  state.renamingTab = null
  if (keep) renameTab(id, draft.value)
}
const vSelectAll = {
  mounted: (el: HTMLInputElement) =>
    void nextTick(() => {
      el.focus()
      el.select()
    }),
}
</script>

<template>
  <div class="tabbar drag" :class="{ beside: state.sidebarFolded && !state.fullscreen }">
    <div ref="strip" class="tabs" @wheel="onWheel">
      <button
        v-for="(t, i) in s()?.tabs ?? []"
        :key="t.id"
        class="tab no-drag"
        :class="{ on: i === s()?.active, dragging: dragFrom === i, 'drop-before': dropAt === i && dragFrom !== null && dragFrom !== i && dragFrom !== i - 1, 'drop-after': dropAt === i + 1 && i === (s()?.tabs.length ?? 0) - 1 && dragFrom !== i }"
        :draggable="state.renamingTab !== t.id"
        @click="s()!.active = i"
        @dblclick="startRenameTab(t.id)"
        @auxclick.middle="closeTab(t)"
        @dragstart="startTabDrag($event, i)"
        @dragover.prevent="overTab($event, i)"
        @drop.prevent="dropTab"
        @dragend="endTabDrag"
      >
        <span class="num">{{ i + 1 }}</span>
        <i v-if="look(t).working" class="spinner work" title="Working" />
        <span v-else-if="look(t).waiting" class="dot" title="Needs approval" />
        <span v-else-if="look(t).unread" class="dot done" title="Done (unseen)" />
        <Icon v-else :name="look(t).type" :size="13" />
        <!-- the field sits in a button: its keys and clicks stay its own -->
        <input
          v-if="state.renamingTab === t.id"
          v-model="draft"
          v-select-all
          class="rename selectable"
          spellcheck="false"
          :placeholder="look({ ...t, name: undefined }).title"
          @click.stop
          @dblclick.stop
          @keyup.stop
          @keydown.stop="$event.isComposing || $event.keyCode === 229 ? null : $event.key === 'Enter' ? endRename(true) : $event.key === 'Escape' && endRename(false)"
          @blur="endRename(true)"
        />
        <span v-else class="title" :title="`${look(t).title}\nDouble-click to rename`">{{ look(t).title }}</span>
        <span v-if="look(t).more" class="more">+{{ look(t).more }}</span>
        <span class="x" title="Close tab" @click.stop="closeTab(t)"><Icon name="close" :size="10" /></span>
      </button>
    </div>
    <button class="add no-drag" title="New tab (⌘T)" @click="state.overlay = { type: 'chooser', place: 'tab' }"><Icon name="plus" :size="13" /></button>
    <div v-if="s()" class="where" :title="s()!.cwd"><Icon name="folder" :size="12" /> {{ tilde(s()!.cwd) }}</div>
  </div>
</template>

<style scoped>
.tabbar {
  display: flex;
  align-items: flex-end;
  gap: 12px;
  padding: 0 12px 0 6px;
  border-bottom: 1px solid var(--line);
  background: var(--ink);
  min-width: 0;
  transition: padding-left 0.26s cubic-bezier(0.3, 0.75, 0.2, 1);
}
/* With the sidebar folded to a rail, the window's close buttons reach over the tabs' corner. */
.tabbar.beside {
  /* Clear of the traffic lights (which do not zoom), past the 56px rail. */
  padding-left: max(6px, calc(82px / var(--zoom, 1) - 56px));
}
.tabs {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  height: 100%;
  /* the folder gives way long before a tab does */
  flex: 0 1 auto;
  /* faded at an end that has more beyond it */
  container-type: scroll-state;
}
.tabs::after,
.tabs::before {
  content: '';
  position: sticky;
  flex: none;
  width: 18px;
  height: 100%;
  margin-inline: -9px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.15s;
  z-index: 1;
}
.tabs::before {
  left: 0;
  background: linear-gradient(to right, var(--ink), transparent);
}
.tabs::after {
  right: 0;
  background: linear-gradient(to left, var(--ink), transparent);
}
@container scroll-state(scrollable: left) {
  .tabs::before {
    opacity: 1;
  }
}
@container scroll-state(scrollable: right) {
  .tabs::after {
    opacity: 1;
  }
}
.tab {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 31px;
  padding: 0 8px 0 10px;
  border-radius: var(--radius) var(--radius) 0 0;
  color: var(--dim);
  border: 1px solid transparent;
  border-bottom: 0;
  /* gives way down to its number and a little of its name; the open one keeps its width */
  flex: 0 1 auto;
  min-width: 128px;
  transition: color 0.12s, background 0.12s;
}
.tab.on {
  flex: none;
}
.tab.dragging {
  opacity: 0.45;
}
/* where a dragged tab would land */
.tab.drop-before::before,
.tab.drop-after::before {
  content: '';
  position: absolute;
  top: 6px;
  bottom: 4px;
  width: 2px;
  border-radius: 1px;
  background: var(--accent);
}
.tab.drop-before::before {
  left: -2px;
}
.tab.drop-after::before {
  right: -2px;
}
/* only the name gives way */
.tab > :not(.title) {
  flex: none;
}
.tab .title {
  flex: 1 1 auto;
}
.tab:hover {
  color: var(--text);
  background: rgba(var(--wash-rgb), 0.03);
}
.tab.on {
  color: var(--bright);
  background: var(--ground);
  border-color: var(--line);
  /* covers the bar's bottom rule, so the tab opens onto its panes */
  margin-bottom: -1px;
  height: 32px;
}
.tab.on::after {
  content: '';
  position: absolute;
  left: 9px;
  right: 9px;
  top: -1px;
  height: 2px;
  border-radius: 0 0 2px 2px;
  background: var(--accent);
  box-shadow: 0 0 12px var(--accent);
}
.num {
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--faint);
}
.title {
  min-width: 0;
  max-width: 190px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rename {
  height: 22px;
  padding: 0 5px;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--ink);
  color: var(--bright);
  font: inherit;
  outline: none;
  /* As wide as what is typed (or the name it would fall back to). */
  field-sizing: content;
  min-width: 8ch;
  max-width: 30ch;
}
.more {
  font-size: 11px;
  color: var(--faint);
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--warn);
  box-shadow: 0 0 8px var(--warn);
}
.dot.done {
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
}
.work {
  color: var(--green);
}
.x {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: var(--radius);
  color: var(--faint);
  opacity: 0;
}
.tab:hover .x,
.tab.on .x {
  opacity: 1;
}
.x:hover {
  background: var(--line-strong);
  color: var(--bright);
}
.add {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  /* close to the last tab (the bar's gap is for the folder) */
  margin: 0 0 2px -8px;
  border-radius: var(--radius);
  color: var(--dim);
}
.add:hover {
  background: var(--lift);
  color: var(--accent);
}
.where {
  margin-left: auto;
  align-self: center;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--faint);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 0 1000 auto;
  min-width: 0;
}
</style>
