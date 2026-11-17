<script setup lang="ts">
// A font drop-down (Settings): the installed fonts, each named in itself, with a sample beside the
// list drawn in the one under the pointer (or the keys), so a font can be tried before it is chosen.
import { computed, ref } from 'vue'
import { quoteFamily, stackFor } from '../fonts'

const props = defineProps<{
  label: string
  kind: 'ui' | 'mono'
  /** The fonts to offer (the one chosen is kept even if it is no longer installed). */
  fonts: string[]
}>()
const model = defineModel<string>({ required: true })

const offered = computed(() => (model.value && !props.fonts.includes(model.value) ? [model.value, ...props.fonts] : props.fonts))

/** The font being looked at in the open list; null: none, the sample shows the one chosen. */
const looking = ref<string | null>(null)
const shown = computed(() => looking.value ?? model.value)
const sampleStyle = computed(() => ({ fontFamily: stackFor(props.kind, shown.value) }))

function look(e: Event) {
  const option = (e.target as Element).closest('option')
  if (option) looking.value = option.value
}
// Opened again (by the pointer or the keys on the select itself), the list starts from the one chosen.
function opening(e: Event) {
  if (!(e.target as Element).closest('option')) looking.value = null
}
</script>

<template>
  <label>
    {{ label }}
    <select
      v-model="model"
      class="field font-select"
      @pointerover="look"
      @focusin="look"
      @pointerdown="opening"
      @keydown="opening"
      @change="looking = null"
    >
      <div class="font-list">
        <option value="">Default (JetBrains Mono)</option>
        <option v-for="f in offered" :key="f" :value="f" :style="{ fontFamily: quoteFamily(f) }">{{ f }}</option>
      </div>
      <!-- Not a choice: only what the font looks like. -->
      <div class="font-sample" :class="kind" :style="sampleStyle" aria-hidden="true">
        <div class="sample-name">{{ shown || 'Default' }}</div>
        <template v-if="kind === 'ui'">
          <p class="sample-big">Agent finished the task</p>
          <p>Spaces · Tabs · Preview · Changes</p>
          <p>The quick brown fox jumps over the lazy dog.</p>
          <p>エージェントがテストを実行しています（3/5）</p>
          <p class="sample-dim">0123456789 — Ask first · Done in 2m 14s</p>
        </template>
        <template v-else>
          <pre><span class="k">const</span> sum = (a, b) => a + b
<span class="k">let</span> total = <span class="n">0</span>  <span class="c">// 0O 1lI</span>
<span class="c">// |{}[] => != === -></span>
<span class="c">// 日本語のコメントも等幅で</span>
<span class="p">$</span> npm test
<span class="ok">✓</span> 63 passed  <span class="c">ℹ 0 failed</span></pre>
        </template>
      </div>
    </select>
  </label>
</template>

<style scoped>
label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--dim);
  font-size: 12px;
}
/* Open, the list and the sample sit side by side; only the list scrolls. */
.font-select:open::picker(select) {
  display: flex;
  gap: 6px;
  /* As wide as the select, with room for the sample at least. */
  width: max(anchor-size(width), 560px);
  max-block-size: min(420px, 60vh);
  overflow: hidden;
}
.font-list {
  flex: 1 1 0;
  min-width: 0;
  overflow-x: hidden;
  overflow-y: auto;
}
.font-select option {
  font-size: 14px;
}
.font-sample {
  flex: 0 0 300px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--line);
  background: var(--ground);
  color: var(--text);
  font-size: 13px;
  overflow: hidden;
  cursor: default;
}
.font-sample p {
  margin: 0;
  line-height: 1.5;
}
.sample-name {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
  color: var(--accent);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sample-big {
  color: var(--bright);
  font-size: 18px;
  font-weight: 600;
}
.sample-dim {
  color: var(--dim);
  font-size: 12px;
}
.font-sample pre {
  margin: 0;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.6;
  /* Code as it is: lines too long for the sample are cut, not wrapped. */
  white-space: pre;
  overflow: hidden;
}
.k { color: var(--accent); }
.n { color: var(--warn); }
.c { color: var(--faint); }
.p { color: var(--dim); }
.ok { color: var(--green); }
</style>
