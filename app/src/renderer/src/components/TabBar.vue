<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { isBusy } from '../agent'
import { closePane, leaves, renameTab, space, startRenameTab, state, tilde } from '../store'
import type { Tab } from '../store'

const s = space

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

function closeTab(t: Tab) {
  const ids = leaves(t.layout)
  const talked = ids.some((id) => state.agents[id]?.asked)
  const run = () => ids.forEach(closePane)
  if (talked) state.overlay = { type: 'confirm', title: 'Close this tab?', detail: 'The conversation with Claude will be lost', yes: 'Close', run }
  else run()
}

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
/** Room for what is typed, counting a full-width character as two. */
const draftWidth = () => Math.min(30, Math.max(8, [...draft.value].reduce((n, c) => n + (c.charCodeAt(0) > 0xff ? 2 : 1), 2)))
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
    <div class="tabs">
      <button v-for="(t, i) in s()?.tabs ?? []" :key="t.id" class="tab no-drag" :class="{ on: i === s()?.active }" @click="s()!.active = i" @dblclick="startRenameTab(t.id)" @auxclick.middle="closeTab(t)">
        <span class="num">{{ i + 1 }}</span>
        <i v-if="look(t).working" class="spinner work" />
        <span v-else-if="look(t).waiting" class="dot" />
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
          :style="{ width: draftWidth() + 'ch' }"
          @click.stop
          @dblclick.stop
          @keyup.stop
          @keydown.stop="$event.key === 'Enter' ? !$event.isComposing && endRename(true) : $event.key === 'Escape' && endRename(false)"
          @blur="endRename(true)"
        />
        <span v-else class="title" title="Double-click to rename">{{ look(t).title }}</span>
        <span v-if="look(t).more" class="more">+{{ look(t).more }}</span>
        <span class="x" title="Close tab" @click.stop="closeTab(t)"><Icon name="close" :size="10" /></span>
      </button>
      <button class="add no-drag" title="New tab (⌘T)" @click="state.overlay = { type: 'chooser', place: 'tab' }"><Icon name="plus" :size="13" /></button>
    </div>
    <div v-if="s()" class="where"><Icon name="folder" :size="12" /> {{ tilde(s()!.cwd) }}</div>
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
  overflow: hidden;
  height: 100%;
  /* the folder gives way long before a tab does */
  flex: 0 1 auto;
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
  flex: none;
  transition: color 0.12s, background 0.12s;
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
  width: 28px;
  height: 28px;
  margin: 0 0 2px 2px;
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
