<script setup lang="ts">
import { ref } from 'vue'
import ChatBox from '../components/ChatBox.vue'
import AnswerStream from '../components/AnswerStream.vue'
import { useStatus } from '../status'

const { say } = useStatus()
const asked = ref<string | null>(null)
const uneven = ref(false)

function send(q: string) {
  asked.value = q
  say(`Asked: ${q}`)
}
</script>

<template>
  <section>
    <h2>Ask</h2>
    <ChatBox @send="send" />
    <label class="row"><input id="uneven" v-model="uneven" type="checkbox" /> Uneven stream</label>
    <AnswerStream :question="asked" :uneven="uneven" @done="say('Answered')" />
  </section>
</template>
