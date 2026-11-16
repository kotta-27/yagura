<script setup lang="ts">
import { computed, ref } from 'vue'
import AppButton from '../components/AppButton.vue'
import PasswordField from '../components/PasswordField.vue'
import { useStatus } from '../status'

const { say } = useStatus()
const email = ref('')
const password = ref('')
const remember = ref(false)
const ruleMet = ref(false)
const ready = computed(() => /\S+@\S+/.test(email.value) && ruleMet.value)

function submit() {
  if (!ready.value) return say('Sign-in refused')
  say(`Welcome, ${email.value}${remember.value ? ' (remembered)' : ''}`)
}
</script>

<template>
  <section>
    <h2>Sign in</h2>
    <form @submit.prevent="submit">
      <label>Email <input id="email" v-model="email" type="email" autocomplete="off" /></label>
      <PasswordField v-model="password" @checked="ruleMet = $event" />
      <div class="row">
        <label><input id="remember" v-model="remember" type="checkbox" /> Remember me</label>
        <AppButton type="submit" :disabled="!ready">Sign in</AppButton>
      </div>
    </form>
  </section>
</template>
