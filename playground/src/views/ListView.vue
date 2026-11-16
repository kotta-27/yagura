<script setup lang="ts">
import { computed, ref } from 'vue'
import AppButton from '../components/AppButton.vue'
import SortMenu from '../components/SortMenu.vue'
import { useStatus } from '../status'

const { say } = useStatus()
const items = ref([
  { title: 'Booking a meeting room', views: 120, at: 3 },
  { title: 'Expense claims', views: 340, at: 1 },
  { title: 'Ordering supplies', views: 75, at: 2 },
])
const order = ref('Newest')
const animate = ref(true)
const sorted = computed(() =>
  [...items.value].sort((a, b) => (order.value === 'Most viewed' ? b.views - a.views : order.value === 'Oldest' ? b.at - a.at : a.at - b.at)),
)

function choose(option: string) {
  order.value = option
  say(`Sorted by ${option}`)
}
</script>

<template>
  <section>
    <h2>List</h2>
    <div class="row">
      <SortMenu :options="['Newest', 'Oldest', 'Most viewed']" :animate="animate" @choose="choose" />
      <AppButton @click="say(`${items.length} items`)">Count</AppButton>
      <label><input id="animate" v-model="animate" type="checkbox" /> Animate menu</label>
    </div>
    <ol id="items">
      <li v-for="i in sorted" :key="i.title">{{ i.title }} <span class="muted">({{ i.views }} views)</span></li>
    </ol>
  </section>
</template>
