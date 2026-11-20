<script setup lang="ts">
// Small stroke icons, drawn on a 16-unit grid.
defineProps<{ name: keyof typeof PATHS; size?: number }>()
</script>

<script lang="ts">
const PATHS = {
  agent: 'M8 1.8v12.4M2.6 4.9l10.8 6.2M13.4 4.9L2.6 11.1',
  term: 'M2.5 4.5l3.5 3.5-3.5 3.5M8 12h5.5',
  web: 'M8 1.8a6.2 6.2 0 100 12.4A6.2 6.2 0 008 1.8zM1.8 8h12.4M8 1.8c-2 2-2 10.4 0 12.4M8 1.8c2 2 2 10.4 0 12.4',
  plus: 'M8 3v10M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  edit: 'M3 13l.7-2.8 7.4-7.4 2.1 2.1-7.4 7.4zM9.7 4.2l2.1 2.1',
  splitRow: 'M2.5 3h11v10h-11zM8 3v10',
  splitCol: 'M2.5 3h11v10h-11zM2.5 8h11',
  zoom: 'M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3',
  swap: 'M3 5.5h9.5M10 3l2.5 2.5L10 8M13 10.5H3.5M6 8l-2.5 2.5L6 13',
  reload: 'M13 8a5 5 0 11-1.5-3.6M13 2.5v2.4h-2.4',
  back: 'M9.5 3.5L5 8l4.5 4.5',
  forward: 'M6.5 3.5L11 8l-4.5 4.5',
  pick: 'M2.5 5V2.5H5M11 2.5h2.5V5M13.5 11v2.5H11M5 13.5H2.5V11M6 8h4M8 6v4',
  // a cog: eight teeth round a hub (a ring of rays alone reads as a sun)
  gear: 'M12.73 6.73L14.52 6.97L14.52 9.03L12.73 9.27L12.24 10.45L13.34 11.88L11.88 13.34L10.45 12.24L9.27 12.73L9.03 14.52L6.97 14.52L6.73 12.73L5.55 12.24L4.12 13.34L2.66 11.88L3.76 10.45L3.27 9.27L1.48 9.03L1.48 6.97L3.27 6.73L3.76 5.55L2.66 4.12L4.12 2.66L5.55 3.76L6.73 3.27L6.97 1.48L9.03 1.48L9.27 3.27L10.45 3.76L11.88 2.66L13.34 4.12L12.24 5.55ZM10 8a2 2 0 1 1-4 0a2 2 0 1 1 4 0Z',
  help: 'M6 6a2 2 0 113.2 1.6c-.7.5-1.2 1-1.2 1.9M8 11.8v.4',
  folder: 'M2 4.5h4l1.3 1.5H14v6.5H2z',
  external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9.5v4h-9v-9h4',
  branch: 'M4.5 2.5v11M4.5 10c0-3 7-1.5 7-5M11.5 2.5v2.5',
  send: 'M8 13V3M3.5 7.5L8 3l4.5 4.5',
  down: 'M8 3v10M3.5 8.5L8 13l4.5-4.5',
  stop: 'M4.5 4.5h7v7h-7z',
  image: 'M2.5 3h11v10h-11zM2.5 10.5l3-3 2.5 2.5 2-2 3.5 3.5M10.5 6a.6.6 0 100-.01',
  check: 'M3 8.5l3.2 3.2L13 4.8',
  chevron: 'M5 6.5l3 3 3-3',
  preview: 'M2.5 3h11v10h-11zM9.5 3v10M11.5 8h.01',
  sidebar: 'M2 3h12v10H2zM6 3v10',
  screen: 'M1.8 3h12.4v8H1.8zM6 13.5h4M8 11v2.5',
  diff: 'M3 2.5h10v11H3zM6 6h4M8 4v4M6 11h4',
  note: 'M2.5 3h11v8h-6l-3 2.5V11h-2z',
  // three shapes round a table
  council: 'M8 2.2a2 2 0 100 4 2 2 0 000-4zM3.6 9.6a2 2 0 100 4 2 2 0 000-4zM12.4 9.6a2 2 0 100 4 2 2 0 000-4zM6.6 5.8L4.6 9.8M9.4 5.8l2 4M5.6 11.6h4.8',
  // two figures side by side
  team: 'M5.5 7a2 2 0 100-4 2 2 0 000 4zM2 13c0-2.2 1.5-3.5 3.5-3.5S9 10.8 9 13M11 7.5a1.7 1.7 0 100-3.4 1.7 1.7 0 000 3.4zM11 9.8c1.8 0 3 1.1 3 3.2',
} as const
export { PATHS }
</script>

<template>
  <svg :width="size ?? 14" :height="size ?? 14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="PATHS[name]" />
  </svg>
</template>
