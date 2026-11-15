<script setup lang="ts">
// A subagent the agent started: one row saying what it is for and how far it has got,
// which opens to show what it was told, what it did and what it reported. Several
// running at once each keep to their own row.
import { computed, inject } from 'vue'
import type { ComputedRef } from 'vue'
import ToolGroup from './ToolGroup.vue'
import ToolRow from './ToolRow.vue'
import { eachTool, fmtElapsed, groupEntries, isSubagent, subagentDoing, subagentKind, subagentState, subagentTitle } from '../agent'
import type { ToolEntry } from '../agent'
import { render } from '../markdown'
import { state } from '../store'

const props = defineProps<{ tool: ToolEntry; cwd: string }>()

/** Subagent calls (by tool-use id) with a request waiting for the user's answer. */
const awaiting = inject<ComputedRef<Set<string>>>('awaitingSubagents')

const phase = computed(() => subagentState(props.tool))
const running = computed(() => phase.value === 'running')
const waits = computed(() => running.value && !!awaiting?.value.has(props.tool.toolUseId))
const background = computed(() => !!props.tool.task?.background)
const kind = computed(() => subagentKind(props.tool))
const firstLine = (text: string) => text.split('\n').find((l) => l.trim())?.trim() ?? ''

const toolCount = computed(() => {
  let n = 0
  eachTool(props.tool.children, () => n++)
  return Math.max(n, props.tool.task?.tools ?? 0)
})
const tokens = computed(() => {
  const n = props.tool.task?.tokens ?? 0
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k tok` : n ? `${n} tok` : ''
})
const elapsed = computed(() => {
  const t = props.tool
  const end = background.value ? t.task?.endedAt : t.endedAt
  let ms: number | null = null
  if (t.startedAt && running.value) ms = state.now - t.startedAt
  else if (t.startedAt && end) ms = end - t.startedAt
  else if (t.task?.ms) ms = t.task.ms
  return ms === null ? '' : fmtElapsed(ms / 1000)
})

/**
 * What it handed back: its own closing words where the session passes them on, which the
 * tool result wraps in notes meant for the calling agent. While one in the background
 * runs, its tool result only says that it started.
 */
const report = computed(() => {
  const t = props.tool
  if (running.value) return ''
  return phase.value === 'err' ? t.result || t.task?.summary || '' : t.task?.summary || t.result
})

/** The line under a closed row: what it is doing now, or the start of what it found. */
const now = computed(() => {
  // A report opens with a heading or a list as often as with a sentence; the row shows the words.
  if (!running.value) return firstLine(report.value).replace(/^(#+|[-*>]|\d+\.)\s+/, '').replace(/[*_`]/g, '')
  if (waits.value) return 'Waiting for approval'
  return subagentDoing(props.tool, props.cwd, state.home) || 'Starting…'
})
</script>

<template>
  <div class="card" :class="[phase, { open: tool.open, waits }]">
    <button class="head" :aria-expanded="tool.open" @click="tool.open = !tool.open">
      <span class="status">
        <i v-if="running" class="spinner" />
        <template v-else>{{ phase === 'ok' ? '✓' : phase === 'err' ? '✗' : '■' }}</template>
      </span>
      <span class="kind">{{ kind }}</span>
      <span class="what">{{ subagentTitle(tool) }}</span>
      <span v-if="waits" class="tag warn">Needs approval</span>
      <span v-else-if="background && running" class="tag">Background</span>
      <span v-else-if="phase === 'stopped'" class="tag">Stopped</span>
      <span class="meta">
        <span v-if="toolCount">{{ toolCount }} tools</span>
        <span v-if="tokens">{{ tokens }}</span>
        <span v-if="elapsed" class="time">{{ elapsed }}</span>
      </span>
      <span class="fold">{{ tool.open ? '▾' : '▸' }}</span>
    </button>

    <div v-if="!tool.open && now" class="now">{{ now }}</div>

    <div v-if="tool.open" class="body">
      <details v-if="tool.input.prompt" class="prompt">
        <summary>Prompt</summary>
        <pre class="selectable">{{ tool.input.prompt }}</pre>
      </details>
      <template v-for="b in groupEntries(tool.children)" :key="b.kind === 'group' ? b.key : b.index">
        <ToolGroup v-if="b.kind === 'group'" :items="b.items" :tools="b.tools" :cwd="cwd" />
        <template v-else>
          <template v-for="c in [b.entry]" :key="b.index">
            <SubagentCard v-if="isSubagent(c)" :tool="c" :cwd="cwd" />
            <ToolRow v-else-if="c.kind === 'tool'" :tool="c" :cwd="cwd" />
            <div v-else-if="c.kind === 'assistant' && c.text.trim()" class="said" :title="c.text">{{ firstLine(c.text) }}</div>
          </template>
        </template>
      </template>
      <div v-if="running && !tool.children.length" class="said">{{ now }}</div>
      <div v-if="report" class="report">
        <div class="label">{{ phase === 'err' ? 'Error' : 'Report' }}</div>
        <div class="md selectable" v-html="render(report)" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.card {
  margin: 1px 0 1px 16px;
  min-width: 0;
}
.head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 2px 6px;
  border-radius: var(--radius);
  color: var(--dim);
  min-width: 0;
}
.head:hover {
  background: rgba(var(--wash-rgb), 0.04);
}
.status {
  flex: none;
  width: 12px;
  text-align: center;
  font-family: var(--mono);
  color: var(--blue);
}
.ok > .head .status {
  color: var(--green);
}
.err > .head .status {
  color: var(--red);
}
.stopped > .head .status {
  color: var(--faint);
  font-size: 9px;
}
.waits > .head .status {
  color: var(--warn);
}
/* Narrow, the type gives way before the title, and the title takes a second line before it is cut. */
.kind {
  flex: 0 100 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  font-weight: 700;
  color: var(--accent);
}
.what {
  flex: 0 1 auto;
  min-width: 6em;
  color: var(--text);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.tag {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  color: var(--dim);
  font-size: 11px;
}
.tag.warn {
  border-color: var(--warn);
  color: var(--warn);
}
.meta {
  flex: 1 0 auto;
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  color: var(--faint);
  font-size: 11.5px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.meta .time {
  font-family: var(--mono);
}
.running > .head .time {
  color: var(--text);
}
.fold {
  flex: none;
  width: 10px;
  color: var(--faint);
  font-size: 10px;
}
.now {
  margin: 0 22px 2px 26px;
  color: var(--faint);
  font-family: var(--mono);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.err > .now {
  color: var(--red);
}
.body {
  margin: 2px 0 6px 11px;
  padding: 2px 0 2px 0;
  border-left: 1px solid var(--line-strong);
  min-width: 0;
}
.running > .body {
  border-left-color: color-mix(in srgb, var(--blue) 45%, transparent);
}
.said {
  margin-left: 22px;
  padding: 1px 6px;
  color: var(--faint);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.prompt {
  margin: 0 0 4px 22px;
  font-size: 12px;
  color: var(--dim);
}
.prompt summary {
  padding: 1px 6px;
  cursor: pointer;
  color: var(--faint);
}
.prompt summary:hover {
  color: var(--text);
}
pre {
  margin: 4px 0 4px 6px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--ink);
  color: var(--dim);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 240px;
  overflow: auto;
}
.report {
  margin: 6px 0 0 28px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--ink);
  max-height: 420px;
  overflow: auto;
  font-size: 13px;
}
.err > .body > .report {
  border-color: color-mix(in srgb, var(--red) 40%, transparent);
}
.report .label {
  margin-bottom: 4px;
  color: var(--faint);
  font-size: 11px;
}
</style>
