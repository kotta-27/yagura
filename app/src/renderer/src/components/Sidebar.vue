<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { agentDoing, awaitingSubagents, distinctTitles, fmtElapsed, isBusy, isSubagent, lastRequest, subagentDoing, subagentKind, subagentState, subagentTitle } from '../agent'
import type { Entry, ToolEntry } from '../agent'
import { focusPane, leaves, renameSpace, requestCloseSpace, startRenameSpace, state } from '../store'
import type { Space, UsageItem } from '../store'

/** How many agents of a space are waiting for approval, at work, and done. */
function counts(s: Space) {
  const agents = s.tabs.flatMap((t) => leaves(t.layout)).map((id) => state.agents[id]).filter(Boolean)
  return {
    waiting: agents.filter((a) => a.phase === 'waiting').length,
    working: agents.filter((a) => (a.phase === 'starting' && a.asked) || a.phase === 'running' || a.phase === 'responding').length,
    error: agents.filter((a) => a.phase === 'error').length,
    unread: agents.filter((a) => a.unread && a.phase !== 'waiting').length,
  }
}

/**
 * What a space's agents are doing, for its card: each agent at work (or waiting, or done and
 * not yet seen) on a row of its own, named by the work and saying what it does now, with the
 * subagents it has running under it.
 */
type Row =
  | { kind: 'agent'; key: string; pane: string; title: string; doing: string; since: number | null; mark: 'work' | 'wait' | 'done' }
  | { kind: 'sub'; key: string; pane: string; title: string; doing: string; since: number | null; depth: number; waits: boolean; tip: string }

const rows = computed(() =>
  state.spaces.map((s) => {
    const out: Row[] = []
    for (const pane of s.tabs.flatMap((t) => leaves(t.layout))) {
      const a = state.agents[pane]
      if (!a || !a.asked) continue
      const working = isBusy(a)
      const mark = a.phase === 'waiting' ? 'wait' : working ? 'work' : a.unread ? 'done' : null
      if (!mark) continue
      out.push({
        kind: 'agent',
        key: pane,
        pane,
        title: a.summary || lastRequest(a) || 'Agent',
        doing: mark === 'done' ? 'Done (unseen)' : agentDoing(a, state.home),
        since: mark === 'done' ? null : a.turnStarted,
        mark,
      })
      const held = awaitingSubagents(a)
      const walk = (list: Entry[], depth: number) => {
        for (const e of list) {
          if (!isSubagent(e)) continue
          const running = subagentState(e) === 'running'
          if (running) {
            const waits = held.has(e.toolUseId)
            out.push({
              kind: 'sub',
              key: e.toolUseId,
              pane,
              title: subagentTitle(e) || kindOf(e),
              doing: waits ? 'Waiting for approval' : subagentDoing(e, a.cwd, state.home) || 'Starting…',
              since: e.startedAt,
              depth,
              waits,
              tip: `${kindOf(e)} — ${subagentTitle(e)}`,
            })
          }
          walk(e.children, running ? depth + 1 : depth)
        }
      }
      walk(a.entries, 1)
    }
    // Subagents started side by side often share how their titles begin: show where they differ.
    for (let i = 0; i < out.length; ) {
      const r = out[i]
      let j = i
      while (j < out.length && out[j].kind === 'sub' && r.kind === 'sub' && out[j].pane === r.pane && (out[j] as typeof r).depth === r.depth) j++
      if (j - i > 1) distinctTitles(out.slice(i, j).map((x) => x.title)).forEach((t, k) => (out[i + k].title = t))
      i = Math.max(j, i + 1)
    }
    return out
  }),
)
const elapsed = (since: number | null) => (since ? fmtElapsed((state.now - since) / 1000) : '')
const kindOf = subagentKind

function usageName(u: UsageItem) {
  if (u.label === 'Current session') return '5-hour'
  if (u.label === 'Current week (all models)') return 'Weekly'
  const m = u.label.match(/^Current week \((.+)\)$/)
  return m ? `Weekly ${m[1]}` : u.label
}

/** "Nov 15 at 4:30am (Asia/Tokyo)" → "4:30am" today, else "Nov 20 2pm". */
function resetAt(u: UsageItem) {
  if (!u.resets) return ''
  const s = u.resets.split(' (')[0]
  const [day, time] = s.split(' at ')
  if (!time) return s
  const today = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric' })
  return day === today ? time : `${day} ${time}`
}

const level = (pct: number) => (pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low')

// ── the 5-hour window, first ────────────────────────────────
// It is the limit met in a day's work: shown large, with the time left until it resets.
// The weekly ones follow, small.

const session = computed(() => state.usage.find((u) => u.label === 'Current session'))
const weekly = computed(() => state.usage.filter((u) => u.label !== 'Current session'))

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** When a window resets, from "Nov 15 at 4:30am (Asia/Tokyo)" or "4:30am (…)" (today); read as local time. */
function resetDate(u: UsageItem): Date | null {
  if (!u.resets) return null
  const s = u.resets.split(' (')[0].trim()
  const m = /^(?:([A-Z][a-z]{2}) (\d{1,2})(?:,? (\d{4}))? at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(s)
  if (!m) return null
  const now = new Date(state.now)
  let hour = Number(m[4]) % 12
  if (m[6].toLowerCase() === 'pm') hour += 12
  const d = new Date(now)
  if (m[1]) d.setMonth(MONTHS.indexOf(m[1]), Number(m[2]))
  if (m[3]) d.setFullYear(Number(m[3]))
  d.setHours(hour, Number(m[5] ?? 0), 0, 0)
  // A date without a year that has passed long ago is next year's (Dec → Jan).
  if (!m[3] && d.getTime() < now.getTime() - 86_400_000 * 30) d.setFullYear(d.getFullYear() + 1)
  return d
}

/** The time until a window resets: "1h 12m" (long) or "1:12" (short); '' when unknown or past. */
function timeLeft(u: UsageItem, short = false): string {
  const d = resetDate(u)
  if (!d) return ''
  const mins = Math.ceil((d.getTime() - state.now) / 60_000)
  if (mins <= 0) return ''
  const h = Math.floor(mins / 60)
  const mm = mins % 60
  if (short) return `${h}:${String(mm).padStart(2, '0')}`
  return h ? `${h}h${mm ? ` ${mm}m` : ''}` : `${mm}m`
}
const sessionTip = computed(() => {
  const u = session.value
  if (!u) return ''
  const left = timeLeft(u)
  return `5-hour limit ${Math.round(u.pct)}%${left ? `\nResets in ${left} (${resetAt(u)})` : ''}${updated.value ? `\n${updated.value}` : ''}`
})
/** How old the figures are: they are read once a minute, and the server moves them in steps. */
const updated = computed(() => {
  if (!state.usageAt) return ''
  const secs = Math.max(0, Math.round((state.now - state.usageAt) / 1000))
  return secs < 10 ? 'Updated just now' : `Updated ${fmtElapsed(secs)} ago`
})

/** What a space shows on the rail: its first letter, and the most pressing state of its agents. */
const initial = (s: Space) => [...s.name.trim()][0]?.toUpperCase() ?? '·'
function mark(s: Space) {
  const c = counts(s)
  return c.waiting ? 'wait' : c.error ? 'err' : c.unread ? 'done' : c.working ? 'work' : ''
}
const MARKS = { wait: 'Needs approval', err: 'Error', done: 'Done', work: 'Working', '': '' }
function tip(s: Space, i: number) {
  const n = rows.value[i]?.filter((r) => r.kind === 'sub').length
  return [s.name, MARKS[mark(s)], n ? `${n} subagent${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(' — ')
}
const fold = () => (state.sidebarFolded = !state.sidebarFolded)

// ── renaming a space ────────────────────────────────────────

const draft = ref('')
watch(
  () => state.renamingSpace,
  (id) => (draft.value = state.spaces.find((s) => s.id === id)?.name ?? ''),
)
/** Takes the name as typed, or leaves it as it was. Leaving the field keeps what was typed. */
function endRename(keep: boolean) {
  const id = state.renamingSpace
  if (!id) return
  state.renamingSpace = null
  if (keep) renameSpace(id, draft.value)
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
  <aside class="sidebar" :class="{ folded: state.sidebarFolded, fullscreen: state.fullscreen }">
    <!-- folded: a rail of marks -->
    <div class="rail" :inert="!state.sidebarFolded">
      <div class="lights drag" />
      <button class="btn ghost small icon" title="Open sidebar (⌘B)" @click="fold"><Icon name="sidebar" :size="14" /></button>
      <div class="tiles">
        <button v-for="(s, i) in state.spaces" :key="s.id" class="tile" :class="{ on: i === state.active }" :title="tip(s, i)" @click="state.active = i" @dblclick="startRenameSpace(i)">
          {{ initial(s) }}
          <i v-if="mark(s) === 'work'" class="spinner pip" />
          <span v-else-if="mark(s)" class="pip" :class="mark(s)" />
        </button>
        <button class="tile add" title="New space (⇧⌘N)" @click="state.overlay = { type: 'space' }"><Icon name="plus" :size="12" /></button>
      </div>
      <!-- the 5-hour window as a ring with its share, and the time left; the weekly ones as thin bars -->
      <div v-if="session" class="ring-box" :title="sessionTip">
        <div class="ring" :class="level(session.pct)" :style="{ '--p': Math.min(100, session.pct) }">
          <span>{{ Math.round(session.pct) }}</span>
        </div>
        <span v-if="timeLeft(session, true)" class="ring-left">{{ timeLeft(session, true) }}</span>
      </div>
      <div v-if="weekly.length" class="gauges">
        <div v-for="u in weekly" :key="u.label" class="gauge" :class="level(u.pct)" :title="`${usageName(u)} ${Math.round(u.pct)}%${resetAt(u) ? ' (resets ' + resetAt(u) + ')' : ''}${updated ? '\n' + updated : ''}`">
          <div :style="{ width: Math.min(100, u.pct) + '%' }" />
        </div>
      </div>
      <button class="btn ghost small icon" title="Settings (⌘,)" @click="state.overlay = { type: 'settings' }"><Icon name="gear" :size="13" /></button>
    </div>

    <div class="full" :inert="state.sidebarFolded">
    <header class="drag">
      <svg class="mark" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round">
        <!-- a watchtower: roof, platform, braced legs -->
        <path d="M5 7l7-4 7 4M7 7v3h10V7M4 10h16M8 10l-2.5 11M16 10l2.5 11M7.2 14h9.6M6.3 18h11.4M7.2 14l10.5 4M16.8 14L6.3 18" />
      </svg>
      <span class="word">yagura</span>
      <button class="btn ghost small icon no-drag fold" title="Collapse sidebar (⌘B)" @click="fold"><Icon name="sidebar" :size="14" /></button>
    </header>

    <div class="label">
      <span>Spaces</span>
      <button class="btn ghost small icon no-drag" title="New space (⇧⌘N)" @click="state.overlay = { type: 'space' }"><Icon name="plus" :size="12" /></button>
    </div>
    <nav>
      <div v-for="(s, i) in state.spaces" :key="s.id" class="space" :class="{ on: i === state.active, renaming: state.renamingSpace === s.id }">
        <input
          v-if="state.renamingSpace === s.id"
          v-model="draft"
          v-select-all
          class="field rename selectable"
          spellcheck="false"
          placeholder="Space name"
          @keydown.enter.prevent="!$event.isComposing && endRename(true)"
          @keydown.esc.stop="!$event.isComposing && endRename(false)"
          @blur="endRename(true)"
        />
        <div v-else class="acts">
          <button class="btn ghost small icon" title="Rename (or double-click)" @click="startRenameSpace(i)"><Icon name="edit" :size="11" /></button>
          <button v-if="state.spaces.length > 1" class="btn ghost small icon" title="Delete space" @click="requestCloseSpace(i)"><Icon name="close" :size="11" /></button>
        </div>
        <button class="pick" @click="state.active = i" @dblclick="startRenameSpace(i)">
          <span v-if="state.renamingSpace !== s.id" class="name" :title="s.name">{{ s.name }}</span>
          <span class="meta">
            <Icon name="branch" :size="11" />
            <span class="branch" :title="s.branch ?? 'No git branch'">{{ s.branch ?? '—' }}</span>
            <span class="tabs">{{ s.tabs.length }} {{ s.tabs.length === 1 ? 'tab' : 'tabs' }}</span>
          </span>
          <span v-if="counts(s).waiting || counts(s).working || counts(s).error || counts(s).unread" class="badges">
            <span v-if="counts(s).waiting" class="badge wait">Needs approval {{ counts(s).waiting }}</span>
            <span v-if="counts(s).working" class="badge work"><i class="spinner" /> Working {{ counts(s).working }}</span>
            <span v-if="counts(s).unread" class="badge done">Done {{ counts(s).unread }}</span>
            <span v-if="counts(s).error" class="badge err">Error {{ counts(s).error }}</span>
          </span>
        </button>
        <!-- what the space's agents are doing; a row leads to the agent -->
        <div v-if="rows[i]?.length" class="subs">
          <button
            v-for="r in rows[i]"
            :key="r.key"
            class="sub"
            :class="r.kind === 'agent' ? ['task', r.mark] : { waits: r.waits }"
            :style="r.kind === 'sub' ? { marginLeft: Math.min(r.depth, 3) * 10 + 'px' } : undefined"
            :title="`${r.kind === 'sub' ? r.tip : r.title}\n${r.doing}`"
            @click="focusPane(r.pane)"
          >
            <span class="line">
              <i v-if="r.kind === 'agent' && r.mark === 'work'" class="spinner" />
              <span v-else class="dot" />
              <span class="what">{{ r.title }}</span>
              <span class="time">{{ elapsed(r.since) }}</span>
            </span>
            <span class="doing">{{ r.doing }}</span>
          </button>
        </div>
      </div>
    </nav>

    <section v-if="state.usage.length" class="usage">
      <div class="label"><span>Usage</span></div>
      <div v-if="session" class="session" :class="level(session.pct)" :title="sessionTip">
        <div class="row">
          <span class="what">5-hour limit</span>
          <span class="big">{{ Math.round(session.pct) }}<small>%</small></span>
        </div>
        <div class="track"><div class="fill" :style="{ width: Math.min(100, session.pct) + '%' }" /></div>
        <div v-if="resetAt(session)" class="when">
          <b v-if="timeLeft(session)">{{ timeLeft(session) }} left</b>
          <span>resets {{ resetAt(session) }}</span>
        </div>
      </div>
      <div v-for="u in weekly" :key="u.label" class="meter" :class="level(u.pct)" :title="resetAt(u) ? `Resets ${resetAt(u)}` : ''">
        <span class="name">{{ usageName(u) }}</span>
        <div class="track"><div class="fill" :style="{ width: Math.min(100, u.pct) + '%' }" /></div>
        <span class="pct">{{ Math.round(u.pct) }}%</span>
      </div>
    </section>

    <footer>
      <button class="btn ghost small" title="Settings (⌘,)" @click="state.overlay = { type: 'settings' }"><Icon name="gear" :size="13" /> Settings</button>
      <button class="btn ghost small" @click="state.overlay = { type: 'help' }"><Icon name="help" :size="13" /> Keys</button>
    </footer>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  position: relative;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  border-right: 1px solid var(--line);
  /* The braces of a timber tower, and the lantern hung at its top. */
  background:
    radial-gradient(240px 170px at 22% 0%, rgba(var(--accent-rgb), 0.07), transparent 70%),
    repeating-linear-gradient(56deg, rgba(var(--wash-rgb), 0.018) 0 1px, transparent 1px 22px),
    repeating-linear-gradient(-56deg, rgba(var(--wash-rgb), 0.018) 0 1px, transparent 1px 22px),
    var(--ink);
}
/* The full sidebar keeps its width while the column closes over it, so nothing in it reflows on the way. */
.full {
  position: absolute;
  inset: 0 auto 0 0;
  width: 236px;
  display: flex;
  flex-direction: column;
  transition: opacity 0.18s ease 0.06s, transform 0.26s cubic-bezier(0.3, 0.75, 0.2, 1);
}
.folded .full {
  opacity: 0;
  transform: translateX(-14px);
  transition-delay: 0s;
  pointer-events: none;
}
.fold {
  margin-left: auto;
  color: var(--dim);
}
.rail {
  position: absolute;
  inset: 0 auto 0 0;
  width: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding-bottom: 8px;
  opacity: 0;
  transform: translateX(10px);
  pointer-events: none;
  transition: opacity 0.14s ease, transform 0.26s cubic-bezier(0.3, 0.75, 0.2, 1);
}
.folded .rail {
  opacity: 1;
  transform: none;
  pointer-events: auto;
  transition-delay: 0.1s, 0s;
}
.lights {
  align-self: stretch;
  height: calc(36px / var(--zoom, 1));
  flex: none;
}
.rail > .btn {
  color: var(--dim);
}
.tiles {
  flex: 1;
  align-self: stretch;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 4px 0;
}
.tile {
  position: relative;
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--dim);
  font-weight: 700;
  font-size: 13px;
  transition: background 0.12s, border-color 0.12s;
}
.tile:hover {
  background: rgba(var(--wash-rgb), 0.04);
  color: var(--text);
}
.tile.on {
  background: var(--raised);
  border-color: var(--accent-deep);
  color: var(--bright);
  box-shadow: inset 2px 0 0 var(--accent);
}
.tile.add {
  border-style: dashed;
  color: var(--faint);
}
.pip {
  position: absolute;
  right: -4px;
  top: -4px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px var(--ink);
}
.pip.wait {
  background: var(--warn);
}
.pip.done {
  background: var(--accent);
}
.pip.err {
  background: var(--red);
}
.spinner.pip {
  background: var(--ink);
  color: var(--green);
}
.ring-box {
  flex: none;
  display: grid;
  justify-items: center;
  gap: 2px;
}
/* a ring filled to the share used, the number in it */
.ring {
  --c: var(--accent);
  width: 34px;
  height: 34px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background:
    radial-gradient(closest-side, var(--ink) 74%, transparent 76%),
    conic-gradient(var(--c) calc(var(--p) * 1%), var(--line) 0);
}
.ring.mid {
  --c: var(--warn);
}
.ring.high {
  --c: var(--red);
}
.ring span {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--bright);
}
.ring.mid span {
  color: var(--warn);
}
.ring.high span {
  color: var(--red);
}
.ring-left {
  font-family: var(--mono);
  font-size: 10px;
  color: var(--dim);
}
.gauges {
  flex: none;
  display: grid;
  gap: 3px;
  width: 30px;
  margin-top: 2px;
}
.gauge {
  height: 3px;
  border-radius: 2px;
  background: var(--line);
  overflow: hidden;
}
.gauge div {
  height: 100%;
  background: var(--dim);
}
.gauge.mid div {
  background: var(--warn);
}
.gauge.high div {
  background: var(--red);
}
header {
  height: 40px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  /* Left: clear of the traffic lights. Right: the button lines up with "+" below. */
  padding: 0 10px 0 calc(82px / var(--zoom, 1));
  color: var(--accent);
  transition: padding-left 0.2s ease;
}
/* No traffic lights in full screen: the name starts where the labels below do. */
.fullscreen header {
  padding-left: 16px;
}
/* Folded, the full sidebar is invisible but still laid out, and a drag region there would
   take the clicks meant for the rail under it (its open button sits inside it in full screen). */
.folded .full .drag {
  -webkit-app-region: no-drag;
}
/* Open, the rail is hidden under the full sidebar: its strip for the traffic lights must not
   drag either. */
.sidebar:not(.folded) .rail .drag {
  -webkit-app-region: no-drag;
}
.fullscreen .lights {
  height: 8px;
}
/* Small zooms leave the header short (the gap for the traffic lights does not shrink): the
   tower keeps its size and the name gives way. */
header .mark {
  flex: none;
}
.word {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-family: var(--mono);
  font-weight: 700;
  letter-spacing: 0.14em;
  font-size: 12.5px;
}
.label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 10px 6px 16px;
  color: var(--faint);
  font-size: 11px;
  letter-spacing: 0.12em;
}
nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.space {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  border-radius: var(--radius);
  color: var(--dim);
  transition: background 0.12s;
}
.space:hover {
  background: rgba(var(--wash-rgb), 0.035);
}
/* rename / delete: over the row's top-right corner, while the pointer is on the row */
.acts {
  position: absolute;
  top: 5px;
  right: 5px;
  z-index: 1;
  display: none;
  gap: 1px;
  border-radius: var(--radius);
  background: var(--raised);
}
.space:hover > .acts,
.acts:focus-within {
  display: flex;
}
.rename {
  margin: 5px 6px 0 8px;
  width: auto;
  height: 24px;
  padding: 0 5px;
  font-weight: 700;
  color: var(--bright);
}
.renaming .pick {
  padding-top: 3px;
}
.pick {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 8px 10px 8px 12px;
  min-width: 0;
}
.space.on {
  background: var(--raised);
  color: var(--text);
  box-shadow: inset 0 0 0 1px var(--line);
}
.space.on::before {
  content: '';
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 2px;
  background: var(--accent);
  box-shadow: 0 0 10px var(--accent);
}
.name {
  font-weight: 700;
  color: inherit;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.space.on .name {
  color: var(--bright);
}
.meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--faint);
  min-width: 0;
}
.branch {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.tabs {
  margin-left: auto;
  flex: none;
}
.badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}
.badge {
  font-size: 11px;
  padding: 0 6px;
  border-radius: var(--radius);
  line-height: 18px;
}
.badge.wait {
  background: var(--warn);
  color: var(--on-accent);
  font-weight: 700;
}
.badge.work {
  color: var(--green);
  background: color-mix(in srgb, var(--green) 12%, transparent);
}
.badge.done {
  color: var(--accent);
  background: var(--accent-wash);
}
.badge.err {
  color: var(--red);
  background: color-mix(in srgb, var(--red) 12%, transparent);
}
.subs {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 0 6px 7px 12px;
}
.sub {
  text-align: left;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 2px 4px 3px 7px;
  border-left: 1px solid color-mix(in srgb, var(--blue) 45%, transparent);
  border-radius: 0 var(--radius) var(--radius) 0;
}
.sub:hover {
  background: rgba(var(--wash-rgb), 0.05);
}
.sub.waits {
  border-left-color: var(--warn);
}
.line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text);
}
.dot {
  flex: none;
  align-self: center;
  width: 5px;
  height: 5px;
  border-radius: 1px;
  background: var(--blue);
}
.sub.waits .dot {
  background: var(--warn);
}
.what {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.time {
  flex: none;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--faint);
}
.doing {
  padding-left: 11px;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub.task {
  border-left-color: color-mix(in srgb, var(--green) 55%, transparent);
}
.sub.task .line {
  font-size: 12px;
  font-weight: 700;
}
.sub.task .spinner {
  flex: none;
  align-self: center;
  width: 8px;
  height: 8px;
  color: var(--green);
}
.sub.task.wait {
  border-left-color: var(--warn);
}
.sub.task.wait .dot {
  background: var(--warn);
}
.sub.task.wait .doing {
  color: var(--warn);
}
.sub.task.done {
  border-left-color: var(--accent);
}
.sub.task.done .dot {
  background: var(--accent);
  border-radius: 50%;
}
.sub.waits .doing {
  color: var(--warn);
}
.usage {
  flex: none;
  padding: 0 0 4px;
  border-top: 1px solid var(--line);
}
/* the 5-hour window: large */
.session {
  --c: var(--accent);
  margin: 0 10px 8px;
  padding: 9px 10px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--c) 6%, var(--raised));
}
.session.mid {
  --c: var(--warn);
}
.session.high {
  --c: var(--red);
  border-color: color-mix(in srgb, var(--red) 45%, transparent);
}
.session .row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.session .what {
  color: var(--text);
  font-size: 12px;
  font-weight: 700;
}
.session .big {
  font-family: var(--mono);
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: var(--bright);
}
.session.mid .big,
.session.high .big {
  color: var(--c);
}
.session .big small {
  margin-left: 1px;
  font-size: 12px;
  color: var(--dim);
}
.session .track {
  height: 7px;
  margin: 7px 0 6px;
  border-radius: 4px;
}
.session .fill {
  background: var(--c);
  box-shadow: 0 0 10px color-mix(in srgb, var(--c) 60%, transparent);
}
.session .when {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--faint);
  white-space: nowrap;
}
.session .when b {
  color: var(--text);
  font-weight: 700;
}
/* the weekly ones: a line each */
.meter {
  display: grid;
  grid-template-columns: 88px 1fr 34px;
  align-items: center;
  gap: 8px;
  padding: 2px 16px 4px;
  font-size: 11px;
  color: var(--dim);
}
.meter .name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pct {
  font-family: var(--mono);
  text-align: right;
  color: var(--dim);
}
.track {
  height: 3px;
  border-radius: 2px;
  background: var(--line);
  overflow: hidden;
}
.fill {
  height: 100%;
  border-radius: 2px;
  background: var(--dim);
  transition: width 0.4s;
}
.meter.mid .fill {
  background: var(--warn);
}
.meter.high .fill {
  background: var(--red);
}
.meter.mid .pct {
  color: var(--warn);
}
.meter.high .pct {
  color: var(--red);
}
footer {
  flex: none;
  display: flex;
  gap: 2px;
  padding: 6px 8px;
  border-top: 1px solid var(--line);
}
</style>
