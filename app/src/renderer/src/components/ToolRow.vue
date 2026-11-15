<script setup lang="ts">
// One tool call in a conversation: a single line that opens to show what it did.
import { computed } from 'vue'
import DiffView from './DiffView.vue'
import { editDiff, fileSrc, linesOf, toolLabel, toolSummary } from '../agent'
import type { ToolEntry } from '../agent'
import { state } from '../store'

const props = defineProps<{ tool: ToolEntry; cwd: string }>()

const summary = computed(() => toolSummary(props.tool.name, props.tool.input, props.cwd, state.home))

const stat = computed(() => {
  const t = props.tool
  if (t.name === 'Edit') {
    const d = editDiff(String(t.input.old_string ?? ''), String(t.input.new_string ?? ''))
    return { add: d.added.length, del: d.removed.length }
  }
  if (t.name === 'Write') return { add: linesOf(String(t.input.content ?? '')).length, del: 0 }
  return null
})

/** The gist of the result on the row itself. */
const gist = computed(() => {
  const t = props.tool
  const lines = t.result.split('\n').filter((l) => l.trim())
  if (t.status === 'err') return lines[0] ?? ''
  if (t.status !== 'ok' || !lines.length || t.images.length) return ''
  if (t.name === 'Read') return `${linesOf(t.result).length} lines`
  if (['Bash', 'Grep', 'Glob', 'WebSearch', 'WebFetch'].includes(t.name)) return lines.length > 1 ? `${lines[0]}  (+${lines.length - 1} lines)` : lines[0]
  return ''
})

function showImage(path: string) {
  state.overlay = { type: 'image', src: fileSrc(path), label: path.split('/').pop() ?? '' }
}
</script>

<template>
  <div class="tool" :class="[tool.status, { open: tool.open }]">
    <button class="line" @click="tool.open = !tool.open">
      <span class="status">
        <i v-if="tool.status === 'running'" class="spinner" />
        <template v-else>{{ tool.status === 'ok' ? '✓' : '✗' }}</template>
      </span>
      <span class="name">{{ toolLabel(tool.name) }}</span>
      <span class="summary">{{ summary }}</span>
      <span v-if="stat" class="stat"><b class="add">+{{ stat.add }}</b><b v-if="stat.del" class="del">−{{ stat.del }}</b></span>
      <span v-if="gist" class="gist">{{ gist }}</span>
    </button>
    <div v-if="tool.images.length" class="images">
      <button v-for="p in tool.images" :key="p" class="thumb" @click="showImage(p)"><img :src="fileSrc(p)" alt="" /></button>
    </div>
    <div v-if="tool.open" class="detail">
      <DiffView v-if="tool.name === 'Edit'" :before="String(tool.input.old_string ?? '')" :after="String(tool.input.new_string ?? '')" />
      <DiffView v-else-if="tool.name === 'Write'" :after="String(tool.input.content ?? '')" :limit="60" />
      <pre v-else-if="tool.name === 'Bash'" class="selectable cmd">$ {{ tool.input.command }}</pre>
      <pre v-if="tool.result && tool.name !== 'Edit' && tool.name !== 'Write'" class="selectable out">{{ tool.result }}</pre>
    </div>
  </div>
</template>

<style scoped>
.tool {
  margin-left: 16px;
}
.line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 1px 6px;
  border-radius: var(--radius);
  color: var(--dim);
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
  color: var(--blue);
}
.ok .status {
  color: var(--green);
}
.err .status {
  color: var(--red);
}
.name {
  flex: none;
  font-weight: 700;
  color: var(--text);
}
.summary {
  font-family: var(--mono);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 0 1 auto;
}
.stat {
  flex: none;
  display: flex;
  gap: 5px;
  font-family: var(--mono);
  font-size: 12px;
}
.stat .add {
  color: var(--green);
}
.stat .del {
  color: var(--red);
}
.gist {
  flex: 1 1 0;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--faint);
  font-family: var(--mono);
  font-size: 12px;
}
.err .gist {
  color: var(--red);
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
  transition: border-color 0.12s, transform 0.12s;
}
.thumb:hover {
  border-color: var(--accent);
  transform: translateY(-1px);
}
.thumb img {
  display: block;
  max-height: 160px;
  max-width: 320px;
}
.detail {
  margin: 4px 0 8px 26px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
pre {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--ink);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 320px;
  overflow: auto;
}
.cmd {
  color: var(--bright);
}
.out {
  color: var(--dim);
}
</style>
