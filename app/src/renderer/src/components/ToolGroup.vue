<script setup lang="ts">
// A run of tool calls as one line that says what they did, opening to the calls themselves.
import { computed, ref } from 'vue'
import ToolRow from './ToolRow.vue'
import { fileSrc, groupSummary, outputGist, toolLabel, toolSummary } from '../agent'
import type { Entry, ToolEntry } from '../agent'
import { state } from '../store'

const props = defineProps<{ items: Entry[]; tools: ToolEntry[]; cwd: string }>()
const open = ref(false)

const summary = computed(() => groupSummary(props.tools))
const running = computed(() => props.tools.find((t) => t.status === 'running'))
const failed = computed(() => props.tools.filter((t) => t.status === 'err').length)
/** What the last failure said, so it reads without opening the run. */
const why = computed(() => {
  const t = props.tools.findLast((x) => x.status === 'err')
  return t ? outputGist(t.result, true).replace(/\s+\(\d+ lines\)$/, '') : ''
})
/** The run ended in a failure (one retried with success does not count). */
const broken = computed(() => !running.value && props.tools[props.tools.length - 1]?.status === 'err')
/** Pictures the calls brought back (screenshots, say): worth seeing without opening the run. */
const images = computed(() => props.tools.flatMap((t) => t.images))
const now = computed(() => (running.value ? `${toolLabel(running.value.name)} ${toolSummary(running.value.name, running.value.input, props.cwd, state.home)}`.trim() : ''))

function showImage(path: string) {
  state.overlay = { type: 'image', src: fileSrc(path), label: path.split('/').pop() ?? '' }
}
</script>

<template>
  <div class="group" :class="{ open, 'run-going': !!running, 'run-broken': broken }">
    <button class="line" :aria-expanded="open" @click="open = !open">
      <span class="status">
        <i v-if="running" class="spinner" />
        <template v-else>{{ broken ? '✗' : '✓' }}</template>
      </span>
      <span class="summary">{{ summary }}</span>
      <span v-if="failed" class="failed" :title="why">{{ failed }} failed</span>
      <span v-if="failed && !running && why" class="why">{{ why }}</span>
      <span v-if="now" class="now">{{ now }}</span>
      <span class="fold">{{ open ? '▾' : '▸' }}</span>
    </button>
    <div v-if="images.length && !open" class="images">
      <button v-for="p in images" :key="p" class="thumb" @click="showImage(p)"><img :src="fileSrc(p)" alt="" /></button>
    </div>
    <div v-if="open" class="calls">
      <template v-for="(e, i) in items" :key="i">
        <ToolRow v-if="e.kind === 'tool'" :tool="e" :cwd="cwd" />
        <div v-else-if="e.kind === 'thinking' && e.text.trim()" class="thinking">{{ e.text.split('\n').find((l) => l.trim()) }}</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.group {
  margin-left: 16px;
  min-width: 0;
}
.line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 1px 6px;
  border-radius: var(--radius);
  color: var(--dim);
  text-align: left;
  min-width: 0;
}
.line:hover {
  background: rgba(var(--wash-rgb), 0.04);
}
.status {
  flex: none;
  width: 12px;
  text-align: center;
  font-family: var(--mono);
  color: var(--green);
}
.run-going > .line .status {
  color: var(--blue);
}
.run-broken > .line .status,
.failed {
  color: var(--red);
}
.summary {
  flex: none;
  max-width: 70%;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.failed {
  flex: none;
  font-size: 12px;
}
.now {
  flex: 1 1 0;
  min-width: 0;
  color: var(--faint);
  font-family: var(--mono);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fold {
  flex: none;
  margin-left: auto;
  color: var(--faint);
  font-size: 10px;
}
.calls {
  margin: 2px 0 4px 11px;
  border-left: 1px solid var(--line-strong);
}
/* the calls sit under the line, a step in */
.calls :deep(.tool) {
  margin-left: 4px;
}
.thinking {
  margin-left: 22px;
  color: var(--faint);
  font-size: 12px;
  font-style: italic;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.thinking::before {
  content: '✻ ';
}
.images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 4px 0 6px 26px;
}
.thumb {
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--ink);
}
.thumb:hover {
  border-color: var(--accent);
}
.thumb img {
  display: block;
  max-height: 160px;
  max-width: 320px;
}
.why {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--red);
  opacity: 0.8;
  font-family: var(--mono);
  font-size: 12px;
}
</style>
