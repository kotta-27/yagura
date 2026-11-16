<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router'
import { useStatus } from './status'

const { status } = useStatus()
</script>

<template>
  <main>
    <header>
      <h1>Playground</h1>
      <nav>
        <RouterLink to="/">Ask</RouterLink>
        <RouterLink to="/sign-in">Sign in</RouterLink>
        <RouterLink to="/list">List</RouterLink>
      </nav>
    </header>
    <p class="muted">Status: <span id="status">{{ status }}</span></p>
    <RouterView />
  </main>
</template>
