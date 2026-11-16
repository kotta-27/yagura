<script setup lang="ts">
// Sends on Enter, as chat boxes do; Enter while composing (Japanese input) only confirms the text.
import { ref } from 'vue'
import AppButton from './AppButton.vue'

const emit = defineEmits<{ send: [text: string] }>()
const text = ref('')

function send() {
  const q = text.value.trim()
  if (!q) return
  emit('send', q)
  text.value = ''
}
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  send()
}
</script>

<template>
  <textarea id="question" v-model="text" rows="2" placeholder="Ask a question (Enter sends, Shift+Enter adds a line)" @keydown="onKeydown" />
  <div class="row"><AppButton id="send" :disabled="!text.trim()" @click="send">Send</AppButton></div>
</template>
