<script setup lang="ts">
// What an Edit changes, or what a Write puts down.
import { computed } from 'vue'
import { editDiff, linesOf } from '../agent'

const props = defineProps<{ before?: string; after: string; limit?: number }>()

const rows = computed(() => {
  const out: { sign: ' ' | '-' | '+'; text: string }[] = []
  if (props.before === undefined) {
    for (const l of linesOf(props.after)) out.push({ sign: '+', text: l })
  } else {
    const d = editDiff(props.before, props.after)
    for (const l of d.before) out.push({ sign: ' ', text: l })
    for (const l of d.removed) out.push({ sign: '-', text: l })
    for (const l of d.added) out.push({ sign: '+', text: l })
    for (const l of d.after) out.push({ sign: ' ', text: l })
  }
  return out
})
const cut = computed(() => (props.limit && rows.value.length > props.limit ? rows.value.length - props.limit : 0))
</script>

<template>
  <div class="diff selectable">
    <div v-for="(r, i) in cut ? rows.slice(0, limit) : rows" :key="i" class="row" :class="{ add: r.sign === '+', del: r.sign === '-' }">
      <span class="sign">{{ r.sign }}</span><span class="text">{{ r.text || ' ' }}</span>
    </div>
    <div v-if="cut" class="more">… {{ cut }} more lines</div>
  </div>
</template>

<style scoped>
.diff {
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: auto;
  background: var(--ink);
}
.row {
  display: flex;
  white-space: pre;
  color: var(--dim);
  min-width: max-content;
}
.sign {
  flex: none;
  width: 22px;
  text-align: center;
  color: var(--faint);
}
.row.add {
  background: var(--add-bg);
  color: color-mix(in srgb, var(--green) 40%, var(--text));
}
.row.del {
  background: var(--del-bg);
  color: color-mix(in srgb, var(--red) 40%, var(--text));
}
.row.add .sign {
  color: var(--green);
}
.row.del .sign {
  color: var(--red);
}
.text {
  padding-right: 12px;
}
.more {
  padding: 2px 10px;
  color: var(--faint);
}
</style>
