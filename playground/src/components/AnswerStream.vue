<script setup lang="ts">
// A reply that arrives a few characters at a time, after a moment of "Thinking…".
import { ref, watch } from 'vue'

// `uneven` makes it stall halfway and then hold the main thread for a moment, as a slow server and
// heavy rendering would: something for a smoothness check to catch.
const props = defineProps<{ question: string | null; uneven?: boolean }>()
const emit = defineEmits<{ done: [] }>()
const shown = ref('')
const thinking = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

watch(
  () => props.question,
  (q) => {
    clearTimeout(timer)
    shown.value = ''
    if (!q) return
    const reply = `You asked "${q}". Here is an answer that arrives a few characters at a time, as a streamed reply would.`
    thinking.value = true
    let i = 0
    let stalled = false
    const step = () => {
      thinking.value = false
      shown.value = reply.slice(0, (i += 4))
      if (i >= reply.length) return emit('done')
      if (props.uneven && !stalled && i >= reply.length / 2) {
        stalled = true
        timer = setTimeout(() => {
          const until = performance.now() + 250
          while (performance.now() < until) {
            // busy, as heavy rendering would be
          }
          step()
        }, 900)
        return
      }
      timer = setTimeout(step, 40)
    }
    timer = setTimeout(step, 600)
  },
)
</script>

<template>
  <p v-if="thinking" class="muted">Thinking…</p>
  <div id="answer" class="answer" aria-live="polite">{{ shown }}</div>
</template>
