<script setup lang="ts">
defineProps<{ disabled?: boolean; type?: 'button' | 'submit' }>()
</script>

<template>
  <button class="app-button" :type="type ?? 'button'" :disabled="disabled"><slot /></button>
</template>

<style scoped>
.app-button {
  border-radius: 999px;
  padding: 8px 20px;
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(29 35 48 / 0.15);
}
.app-button:disabled {
  box-shadow: none;
}
</style>
