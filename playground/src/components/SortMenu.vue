<script setup lang="ts">
// Opens on pointerdown, as many menu libraries do, and closes on a choice.
import { ref } from 'vue'
import AppButton from './AppButton.vue'

const props = defineProps<{ options: string[]; animate?: boolean }>()
const emit = defineEmits<{ choose: [option: string] }>()
const open = ref(false)

function choose(option: string) {
  open.value = false
  emit('choose', option)
}
</script>

<template>
  <div class="menu">
    <AppButton id="menu-button" aria-haspopup="menu" :aria-expanded="open" @pointerdown.prevent="open = !open">Sort by</AppButton>
    <Transition :name="props.animate ? 'pop' : ''">
      <ul v-if="open" role="menu">
        <li v-for="o in props.options" :key="o" role="menuitem" @click="choose(o)">{{ o }}</li>
      </ul>
    </Transition>
  </div>
</template>

<style scoped>
.pop-enter-active,
.pop-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
</style>
