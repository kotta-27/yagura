<script setup lang="ts">
// An on/off switch in the app's own look, in place of a check box.
defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; change: [boolean] }>()
</script>

<template>
  <button
    type="button"
    class="toggle"
    :class="{ on: modelValue }"
    role="switch"
    :aria-checked="modelValue"
    @click="(emit('update:modelValue', !modelValue), emit('change', !modelValue))"
  >
    <span class="knob" />
  </button>
</template>

<style scoped>
.toggle {
  flex: none;
  position: relative;
  width: 30px;
  height: 17px;
  padding: 0;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: var(--ink);
  transition: background 0.16s, border-color 0.16s;
}
.toggle:hover {
  border-color: var(--dim);
}
.toggle:focus-visible {
  outline: 2px solid rgba(var(--accent-rgb), 0.5);
  outline-offset: 2px;
}
.toggle.on {
  background: var(--accent-deep);
  border-color: var(--accent);
}
.knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--dim);
  transition: transform 0.18s cubic-bezier(0.3, 0.75, 0.2, 1), background 0.16s;
}
.on .knob {
  transform: translateX(13px);
  background: var(--bright);
  box-shadow: 0 0 8px rgba(var(--accent-rgb), 0.6);
}
</style>
