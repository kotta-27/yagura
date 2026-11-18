<script setup lang="ts">
// What an Edit changes, or what a Write puts down.
import { computed, ref } from 'vue'
import { editDiff, linesOf } from '../agent'
import type { Hunk } from '../agent'

const props = defineProps<{ before?: string; after?: string; hunks?: Hunk[]; limit?: number }>()

type Row = { sign: ' ' | '-' | '+' | '…'; text: string; num?: number }

const numbered = computed(() => !!props.hunks?.length)

const rows = computed(() => {
  const out: Row[] = []
  if (props.hunks?.length) {
    // From the file as edited: each line with its number (the old one for a removed line).
    props.hunks.forEach((h, i) => {
      if (i) out.push({ sign: '…', text: '' })
      let oldNo = h.oldStart
      let newNo = h.newStart
      for (const l of h.lines) {
        const sign = l[0]
        if (sign === '-') out.push({ sign: '-', text: l.slice(1), num: oldNo++ })
        else if (sign === '+') out.push({ sign: '+', text: l.slice(1), num: newNo++ })
        else if (sign === ' ') {
          out.push({ sign: ' ', text: l.slice(1), num: newNo++ })
          oldNo++
        }
      }
    })
    return out
  }
  if (props.before === undefined) {
    for (const l of linesOf(props.after ?? '')) out.push({ sign: '+', text: l })
  } else {
    const d = editDiff(props.before, props.after ?? '')
    for (const l of d.before) out.push({ sign: ' ', text: l })
    for (const l of d.removed) out.push({ sign: '-', text: l })
    for (const l of d.added) out.push({ sign: '+', text: l })
    for (const l of d.after) out.push({ sign: ' ', text: l })
  }
  return out
})
const all = ref(false)
const cut = computed(() => (!all.value && props.limit && rows.value.length > props.limit ? rows.value.length - props.limit : 0))
</script>

<template>
  <div class="diff selectable">
    <div v-for="(r, i) in cut ? rows.slice(0, limit) : rows" :key="i" class="row" :class="{ add: r.sign === '+', del: r.sign === '-', gap: r.sign === '…' }">
      <span v-if="numbered" class="num">{{ r.num ?? '' }}</span><span class="sign">{{ r.sign }}</span><span class="text">{{ r.text || ' ' }}</span>
    </div>
    <button v-if="cut" class="more" @click="all = true">Show {{ cut }} more lines</button>
  </div>
</template>

<style scoped>
.diff {
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.55;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  max-height: 420px;
  overflow: auto;
  background: var(--ink);
}
.row {
  display: flex;
  white-space: pre;
  color: var(--dim);
  min-width: max-content;
}
.num {
  flex: none;
  min-width: 4.5ch;
  padding: 0 4px 0 8px;
  text-align: right;
  color: var(--faint);
  user-select: none;
}
.row.gap {
  color: var(--faint);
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
  display: block;
  width: 100%;
  text-align: left;
  position: sticky;
  left: 0;
  padding: 2px 10px;
  color: var(--faint);
}
.more:hover {
  color: var(--text);
}
</style>
