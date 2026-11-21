<script setup lang="ts">
// A box standing on the Team pane's floor (TeamPane.vue), which is seen from above at an angle: its top and
// the two sides that face the viewer (south and east). Sizes are in the floor's px: `w` across, `d` deep,
// `h` tall, at `x`, `y` on the floor and `z` above it. Slots put things on the top and the south side.
defineProps<{ w: number; d: number; h: number; x?: number; y?: number; z?: number; studs?: boolean }>()
</script>

<template>
  <div class="box" :style="{ left: `${x ?? 0}px`, top: `${y ?? 0}px`, width: `${w}px`, height: `${d}px`, transform: `translateZ(${z ?? 0}px)` }">
    <div class="face east" :style="{ width: `${h}px` }" />
    <div class="face south" :style="{ height: `${h}px` }"><slot name="south" /></div>
    <div class="face top" :class="{ studs }" :style="{ transform: `translateZ(${h}px)` }"><slot /></div>
  </div>
</template>

<style scoped>
.box {
  position: absolute;
  transform-style: preserve-3d;
  /* --c: the box's colour; the sides are it in shade. */
  --c: #d9dce2;
}
.face {
  position: absolute;
  backface-visibility: hidden;
}
.top {
  inset: 0;
  background: var(--c);
  transform-style: preserve-3d;
}
.top.studs {
  background:
    radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--c) 86%, #fff) 0 5px, color-mix(in srgb, var(--c) 82%, #000) 5px 6.2px, transparent 6.6px) 0 0 / 20px 20px,
    var(--c);
}
.south {
  left: 0;
  right: 0;
  bottom: 0;
  transform-origin: bottom;
  transform: rotateX(-90deg);
  background: color-mix(in srgb, var(--c) 80%, #000);
}
.east {
  top: 0;
  bottom: 0;
  right: 0;
  transform-origin: right;
  transform: rotateY(90deg);
  background: color-mix(in srgb, var(--c) 64%, #000);
}
</style>
