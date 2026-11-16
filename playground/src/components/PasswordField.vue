<script setup lang="ts">
// The rule is checked on keyup, as some forms do: a value set without keys never counts.
const model = defineModel<string>({ default: '' })
const emit = defineEmits<{ checked: [ok: boolean] }>()

const passes = (v: string) => v.length >= 8 && /\d/.test(v)
</script>

<template>
  <label>Password <input id="password" v-model="model" type="password" autocomplete="off" @keyup="emit('checked', passes(model))" /></label>
  <p class="muted">At least 8 characters, with a digit</p>
</template>
