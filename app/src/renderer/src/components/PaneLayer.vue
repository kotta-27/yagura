<script setup lang="ts">
// Every tab of every space stays mounted (hidden when not shown), and panes are placed by
// rectangle rather than nested, so a shell, a page or a conversation is never rebuilt
// when the layout around it changes.
import { computed, ref } from 'vue'
import AgentPane from './AgentPane.vue'
import DiffPane from './DiffPane.vue'
import Icon from './Icon.vue'
import TermPane from './TermPane.vue'
import WebPane from './WebPane.vue'
import { isBusy } from '../agent'
import { arrange, focusPane, KIND_NAMES, leaves, movePane, paneToNewTab, requestClose, requestReplace, state } from '../store'
import type { Dir, Layout, PaneType, Rect, Side, Tab } from '../store'

const layer = ref<HTMLElement>()
const dragging = ref<Dir | null>(null)

const pct = (n: number) => `${n * 100}%`
const box = (r: Rect) => ({ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) })

function shown(t: Tab) {
  if (t.zoom) return { panes: [{ id: t.focus, x: 0, y: 0, w: 1, h: 1 }], dividers: [] }
  return arrange(t.layout)
}

// The divider being dragged: the shield over it takes its :hover away, so it is marked by hand.
const dragNode = ref<Layout | null>(null)

function startDrag(e: MouseEvent, d: { node: Layout & { dir: Dir }; area: Rect }) {
  const el = layer.value
  if (!el) return
  // The second press of a double-click evens the split out (the drag shield would eat a dblclick).
  if (e.detail === 2) {
    d.node.ratio = 0.5
    return
  }
  const bounds = el.getBoundingClientRect()
  dragging.value = d.node.dir
  dragNode.value = d.node
  const move = (ev: MouseEvent) => {
    // Let go outside the window, the mouseup never came: the shield must not stay and eat every scroll and click.
    if (ev.buttons === 0) return up()
    const at = d.node.dir === 'row' ? (ev.clientX - bounds.left) / bounds.width : (ev.clientY - bounds.top) / bounds.height
    const [start, size] = d.node.dir === 'row' ? [d.area.x, d.area.w] : [d.area.y, d.area.h]
    d.node.ratio = Math.min(0.88, Math.max(0.12, (at - start) / size))
  }
  const up = () => {
    dragging.value = null
    dragNode.value = null
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
  window.addEventListener('blur', up, { once: true })
  e.preventDefault()
}

// ── moving a pane by its header ─────────────────────────────
// Dragged onto another pane, it lands on the side of that pane nearest the pointer, or in
// its place (the two change places) when dropped on its middle. A layer over the tab takes
// the pointer meanwhile, so pages and shells under it do not.

const KINDS: PaneType[] = ['agent', 'term', 'web', 'diff']

interface Drop {
  target: string
  side: Side | 'swap'
}
const moving = ref<{ id: string; tab: Tab; area: DOMRect; x: number; y: number; drop: Drop | null } | null>(null)

/** Where a drop at a point would land, as a fraction of the tab: a pane, or the half of one. */
function dropAt(t: Tab, id: string, area: DOMRect, x: number, y: number): Drop | null {
  const fx = (x - area.left) / area.width
  const fy = (y - area.top) / area.height
  const r = arrange(t.layout).panes.find((p) => fx >= p.x && fx <= p.x + p.w && fy >= p.y && fy <= p.y + p.h)
  if (!r || r.id === id) return null
  // Distance to each edge, as a share of the pane's size; the middle third swaps.
  const u = (fx - r.x) / r.w
  const v = (fy - r.y) / r.h
  const edges: [Side, number][] = [
    ['left', u],
    ['right', 1 - u],
    ['up', v],
    ['down', 1 - v],
  ]
  const [side, d] = edges.reduce((m, e) => (e[1] < m[1] ? e : m))
  return { target: r.id, side: d < 0.3 ? side : 'swap' }
}

/** The part of the tab a drop would take, to show before it happens. */
const landing = computed(() => {
  const m = moving.value
  if (!m?.drop) return null
  const r = arrange(m.tab.layout).panes.find((p) => p.id === m.drop!.target)
  if (!r) return null
  const half = { left: { w: r.w / 2 }, right: { x: r.x + r.w / 2, w: r.w / 2 }, up: { h: r.h / 2 }, down: { y: r.y + r.h / 2, h: r.h / 2 }, swap: {} }
  return { ...r, ...half[m.drop.side] }
})

function startMove(e: MouseEvent, t: Tab, id: string) {
  // Not while maximized: the other panes are out of sight, and so would be where this one lands.
  if (e.button !== 0 || t.zoom || (e.target as Element).closest('button, [popover]') || leaves(t.layout).length < 2) return
  const area = (e.currentTarget as Element).closest('.tab-area')!.getBoundingClientRect()
  const x0 = e.clientX
  const y0 = e.clientY
  const move = (ev: MouseEvent) => {
    // Let go outside the window: no mouseup came, so end here rather than leave the layer up.
    if (ev.buttons === 0) return end(new Event('cancel'))
    // A press that stays put is a click (it focuses the pane); a move of a few pixels starts the drag.
    if (!moving.value && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 5) return
    moving.value = { id, tab: t, area, x: ev.clientX, y: ev.clientY, drop: dropAt(t, id, area, ev.clientX, ev.clientY) }
  }
  const end = (ev: Event) => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', end)
    window.removeEventListener('keydown', cancel, true)
    const m = moving.value
    moving.value = null
    if (ev.type === 'mouseup' && m?.drop) movePane(m.id, m.drop.target, m.drop.side)
  }
  const cancel = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape') return
    ev.stopPropagation()
    moving.value = null
    end(ev)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', end)
  window.addEventListener('keydown', cancel, true)
  window.addEventListener('blur', end, { once: true })
}

const DROP_NAMES = { left: 'Place left', right: 'Place right', up: 'Place above', down: 'Place below', swap: 'Swap' }

function headline(id: string) {
  const pane = state.panes[id]
  const agent = state.agents[id]
  if (!agent) return { title: pane.title, note: '' }
  const note =
    agent.phase === 'waiting' ? `Needs approval · ${agent.activity ?? ''}` : agent.asked && isBusy(agent) ? (agent.activity ? `Running · ${agent.activity}` : 'Working') : agent.phase === 'error' ? 'Error' : ''
  return { title: 'Agent', note }
}
</script>

<template>
  <div ref="layer" class="layer">
    <template v-for="(s, si) in state.spaces" :key="s.id">
      <div v-for="(t, ti) in s.tabs" v-show="si === state.active && ti === s.active" :key="t.id" class="tab-area">
        <div
          v-for="r in shown(t).panes"
          :key="r.id"
          class="slot"
          :style="box(r)"
          @mousedown.capture="t.focus !== r.id && focusPane(r.id)"
        >
          <section class="pane" :data-pane="r.id" :class="{ focus: t.focus === r.id, lone: leaves(t.layout).length === 1 }">
            <header
              v-if="leaves(t.layout).length > 1"
              :title="t.zoom ? undefined : 'Drag onto another pane to move it'"
              @mousedown="startMove($event, t, r.id)"
              @dblclick="!($event.target as Element).closest('button, [popover]') && (t.zoom = !t.zoom)"
            >
              <Icon :name="state.panes[r.id].type" :size="12" />
              <span class="title">{{ headline(r.id).title }}</span>
              <span v-if="headline(r.id).note" class="note">{{ headline(r.id).note }}</span>
              <span class="grow" />
              <!-- what this place shows: another kind takes it -->
              <button class="btn ghost small icon kinds" :popovertarget="`kinds-${r.id}`" title="Change what this pane shows"><Icon name="swap" :size="11" /></button>
              <div :id="`kinds-${r.id}`" popover class="menu">
                <div class="menu-title">Show here</div>
                <button
                  v-for="k in KINDS"
                  :key="k"
                  class="item"
                  :class="{ now: state.panes[r.id].type === k }"
                  :disabled="state.panes[r.id].type === k"
                  :popovertarget="`kinds-${r.id}`"
                  popovertargetaction="hide"
                  @click="requestReplace(r.id, k)"
                >
                  <Icon :name="k" :size="13" />{{ KIND_NAMES[k] }}<Icon v-if="state.panes[r.id].type === k" name="check" :size="12" class="tick" />
                </button>
                <hr />
                <button class="item" :popovertarget="`kinds-${r.id}`" popovertargetaction="hide" @click="paneToNewTab(r.id)"><Icon name="plus" :size="13" />Move to new tab</button>
              </div>
              <button class="btn ghost small icon" :class="{ on: t.zoom }" :aria-pressed="t.zoom" :title="t.zoom ? 'Restore' : 'Maximize'" @click="t.zoom = !t.zoom"><Icon name="zoom" :size="11" /></button>
              <button class="btn ghost small icon" title="Close (⌘W)" @click="requestClose(r.id)"><Icon name="close" :size="11" /></button>
            </header>
            <div class="body">
              <AgentPane v-if="state.panes[r.id].type === 'agent'" :pane="state.panes[r.id]" :focused="t.focus === r.id && si === state.active && ti === s.active" />
              <TermPane v-else-if="state.panes[r.id].type === 'term'" :pane="state.panes[r.id]" :focused="t.focus === r.id && si === state.active && ti === s.active" />
              <DiffPane v-else-if="state.panes[r.id].type === 'diff'" :pane="state.panes[r.id]" :focused="t.focus === r.id && si === state.active && ti === s.active" />
              <WebPane v-else :pane="state.panes[r.id]" :focused="t.focus === r.id && si === state.active && ti === s.active" />
            </div>
          </section>
        </div>
        <div
          v-for="(d, di) in shown(t).dividers"
          :key="di"
          class="divider"
          :class="[d.node.dir, { on: dragNode === d.node }]"
          :style="box(d)"
          title="Drag to resize, double-click to even out"
          @mousedown="startDrag($event, d)"
        />
      </div>
      <!-- while a pane is dragged: where it would land -->
      <div v-if="moving && s.tabs.includes(moving.tab) && si === state.active" class="drop-layer">
        <div v-if="landing" class="landing" :style="box(landing)">
          <span>{{ DROP_NAMES[moving.drop!.side] }}</span>
        </div>
      </div>
      <div v-if="si === state.active && !s.tabs.length" class="empty">
        <p>No tabs in this space</p>
        <button class="btn primary" @click="state.overlay = { type: 'chooser', place: 'tab' }"><Icon name="plus" :size="13" /> Open a tab</button>
        <p class="hint"><kbd>⌘T</kbd></p>
      </div>
    </template>
    <!-- Pages would swallow the mouse while a divider is dragged across them. -->
    <div v-if="dragging" class="drag-shield" :class="dragging" />
  </div>
</template>

<style scoped>
.layer {
  position: relative;
  min-height: 0;
  min-width: 0;
}
.tab-area {
  position: absolute;
  inset: 4px;
}
.slot {
  position: absolute;
  padding: 3px;
}
.pane {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--ground);
  overflow: hidden;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.pane.focus:not(.lone) {
  border-color: var(--accent-deep);
  box-shadow: 0 0 0 1px rgba(var(--accent-rgb), 0.16), 0 0 26px rgba(var(--accent-rgb), 0.07);
}
.pane.lone {
  border-color: transparent;
  border-radius: 0;
}
header {
  flex: none;
  height: 28px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 4px 0 10px;
  color: var(--dim);
  border-bottom: 1px solid var(--line);
  background: var(--raised);
  font-size: 12px;
}
.pane.focus header {
  color: var(--text);
}
.pane.focus header > svg:first-child {
  color: var(--accent);
}
.title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 50%;
}
.note {
  color: var(--accent);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.grow {
  flex: 1;
}
.body {
  flex: 1;
  min-height: 0;
  position: relative;
}
.divider {
  position: absolute;
  z-index: 5;
}
.divider.row {
  width: 9px !important;
  margin-left: -4.5px;
  cursor: col-resize;
}
.divider.col {
  height: 9px !important;
  margin-top: -4.5px;
  cursor: row-resize;
}
.divider::after {
  content: '';
  position: absolute;
  inset: 3px;
  border-radius: var(--radius);
  background: var(--accent);
  opacity: 0;
  transition: opacity 0.12s;
}
.divider:hover::after {
  opacity: 0.55;
}
.divider.on::after {
  opacity: 1;
}
header .btn.on {
  color: var(--accent);
}
/* The menu of what a place shows, hung from its button in the top layer. */
.menu {
  position-area: block-end span-inline-start;
  position-try-fallbacks: flip-block, flip-inline;
  margin: 4px 0;
  min-width: 170px;
  padding: 4px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  background: var(--raised);
  color: var(--text);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
}
.menu-title {
  padding: 4px 8px 6px;
  color: var(--faint);
  font-size: 11px;
}
.menu .item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--radius);
  font-size: 13px;
  text-align: left;
}
.menu .item:hover:not(:disabled),
.menu .item:focus-visible {
  outline: none;
  background: var(--accent-wash);
  color: var(--bright);
}
.menu .item.now {
  color: var(--dim);
}
.menu .tick {
  margin-left: auto;
  color: var(--accent);
}
.menu hr {
  margin: 4px 0;
  border: 0;
  border-top: 1px solid var(--line);
}
header[title] {
  cursor: grab;
}
.drop-layer {
  position: absolute;
  inset: 4px;
  z-index: 30;
  cursor: grabbing;
}
.landing {
  position: absolute;
  display: grid;
  place-items: center;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: rgba(var(--accent-rgb), 0.14);
  box-shadow: inset 0 0 30px rgba(var(--accent-rgb), 0.12);
  transition: left 0.1s, top 0.1s, width 0.1s, height 0.1s;
  pointer-events: none;
}
.landing span {
  padding: 3px 9px;
  border-radius: var(--radius);
  background: var(--raised);
  color: var(--bright);
  font-size: 12px;
}
.drag-shield {
  position: fixed;
  inset: 0;
  z-index: 40;
}
.drag-shield.row {
  cursor: col-resize;
}
.drag-shield.col {
  cursor: row-resize;
}
.empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 12px;
  color: var(--dim);
}
.empty p {
  margin: 0;
}
</style>
