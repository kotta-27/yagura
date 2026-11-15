<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { focusedPane, KIND_NAMES, openDiff, openPreview, previewOf, space, tilde } from '../store'

const pane = computed(() => focusedPane())
const preview = computed(() => (pane.value?.type === 'web' ? null : previewOf(pane.value)))
</script>

<template>
  <footer class="status">
    <template v-if="pane">
      <span class="kind">{{ KIND_NAMES[pane.type] }}</span>
      <button v-if="preview" class="btn small go" title="Open preview on the right (⇧⌘P)" @click="openPreview"><Icon name="preview" :size="12" /> Preview</button>
      <span v-if="preview" class="target" :title="preview.shown">{{ preview.shown }}</span>
      <span v-else class="target" :title="pane.type === 'web' ? pane.url : pane.cwd">{{ pane.type === 'web' ? pane.url : tilde(pane.cwd) }}</span>
      <button v-if="pane.type !== 'diff'" class="btn small go" title="Open changes on the right (⇧⌘G)" @click="openDiff()"><Icon name="diff" :size="12" /> Changes</button>
    </template>
    <span class="grow" />
    <span v-if="space()?.branch" class="branch"><Icon name="branch" :size="11" /> {{ space()!.branch }}</span>
    <span class="keys"><kbd>⌘T</kbd> tab&emsp;<kbd>⌘D</kbd> split&emsp;<kbd>⌘W</kbd> close</span>
  </footer>
</template>

<style scoped>
.status {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px 0 0;
  border-top: 1px solid var(--line);
  background: var(--ink);
  color: var(--faint);
  font-size: 11.5px;
  min-width: 0;
  white-space: nowrap;
}
.kind {
  align-self: stretch;
  display: grid;
  place-items: center;
  padding: 0 12px;
  background: var(--raised);
  color: var(--dim);
  border-right: 1px solid var(--line);
}
.go {
  height: 19px;
  border-color: var(--accent-deep);
  color: var(--accent);
  background: var(--accent-wash);
}
.target {
  font-family: var(--mono);
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.grow {
  flex: 1;
}
.branch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--mono);
}
.keys kbd {
  font-size: 10px;
  line-height: 14px;
}
</style>
