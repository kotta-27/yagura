<script setup lang="ts">
// Who in the space is doing what, as a small town of bricks seen from above at an angle. Each folder is
// a plot with a house (its sign says which; its window is lit while someone works there), the files agents
// edited are bricks stacked beside it (the latest on top, a file two agents edited in red), and each agent
// is a figure standing on the plot of the file it touched last. A figure walks across the floor when its
// agent moves on to another folder. Clicking one goes to its pane.
import { computed, onMounted, onUnmounted, ref, watchEffect } from 'vue'
import IsoBox from './IsoBox.vue'
import { fmtElapsed } from '../agent'
import { focusPane, leaves, state } from '../store'
import type { Pane } from '../store'
import { LOBBY, MAX_DESKS, OUTSIDE, teamOf } from '../team'
import type { Desk, Member, Team } from '../team'

const props = defineProps<{ pane: Pane; focused: boolean }>()

/** The space this pane is in. */
const space = computed(() => state.spaces.find((s) => s.tabs.some((t) => leaves(t.layout).includes(props.pane.id))))

// The clock: elapsed times and what counts as "lately" move on with it.
const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined

const team = computed<Team>(() => {
  const s = space.value
  if (!s) return { rooms: [], members: [], clashes: [] }
  const agents = s.tabs.flatMap((t) => leaves(t.layout)).map((id) => state.agents[id]).filter((a) => !!a && a.phase !== 'closed')
  return teamOf(agents, s.cwd, state.home, now.value)
})

// ── the floor, in its own px: plots in a grid, as near square as the rooms allow ──
/** A plot's side, the road between plots, how thick a plate is, how tall a brick. */
const PLOT = 280, ROAD = 28, PLATE = 8, BRICK = 22
/** A roof's slabs from the eaves up (where each starts, how deep it is), and a tree's from the bottom up (how wide). */
const ROOF = [{ y: 8, d: 120 }, { y: 28, d: 80 }, { y: 48, d: 40 }]
const TREE = [44, 32, 18]
const ROOFS = ['#22335a', '#1f8f8a', '#c8452d', '#b58a1f', '#5b3f8f', '#3d7a3a']
// A room keeps its plot while others come: rooms stand in the order they first appeared (the lobby first),
// and a roof's colour comes from the room's name, not from where it stands.
const appeared = ref<string[]>([])
watchEffect(() => {
  const names = team.value.rooms.map((r) => r.name)
  const kept = appeared.value.filter((n) => names.includes(n))
  const next = [...kept, ...names.filter((n) => !kept.includes(n))]
  if (next.join('\n') !== appeared.value.join('\n')) appeared.value = next
})
const roofOf = (name: string) => ROOFS[[...name].reduce((h, ch) => (h * 31 + ch.codePointAt(0)!) >>> 0, 7) % ROOFS.length]
const ordered = computed(() => [...team.value.rooms].sort((a, b) => appeared.value.indexOf(a.name) - appeared.value.indexOf(b.name)))
/**
 * Which square of the grid the n-th room stands on: the squares fill outwards from a corner (1, then a 2×2,
 * then a 3×3 …), so a room's square depends on its number alone and no room moves when another comes.
 */
function squareOf(n: number) {
  const k = Math.floor(Math.sqrt(n)), r = n - k * k
  return r < k ? { col: k, row: r } : { col: r - k, row: k }
}
const plots = computed(() =>
  ordered.value.map((r, i) => ({
    room: r,
    x: squareOf(i).col * (PLOT + ROAD),
    y: squareOf(i).row * (PLOT + ROAD),
    roof: roofOf(r.name),
    busy: r.members.some((m) => m.mood === 'working' || m.mood === 'writing'),
    plain: r.name === LOBBY || r.name === OUTSIDE,
    // The bricks from the ground up: the latest (and a clash) on top, where it is seen first.
    bricks: r.desks.slice(0, MAX_DESKS).reverse(),
  })),
)
const size = computed(() => {
  const far = (k: 'x' | 'y') => Math.max(0, ...plots.value.map((p) => p[k])) + PLOT
  return { w: far('x'), h: far('y') }
})
/** Where each figure stands: in front of its room's house, side by side. */
const figures = computed(() =>
  plots.value.flatMap((p) => p.room.members.map((m, k) => ({ m, room: p.room.name, x: p.x + 44 + (k % 4) * 62, y: p.y + 196 + Math.floor(k / 4) * 44 }))).sort((a, b) => a.m.hue - b.m.hue),
)

// The whole floor is drawn to fit the pane. Seen at this angle it is (w + h) / √2 across and half of that high,
// plus what stands on it.
const stage = ref<HTMLElement>()
const room = ref({ w: 600, h: 500 })
let sizes: ResizeObserver | undefined
onMounted(() => {
  tick = setInterval(() => (now.value = Date.now()), 1000)
  sizes = new ResizeObserver(([e]) => (room.value = { w: e.contentRect.width, h: e.contentRect.height }))
  if (stage.value) sizes.observe(stage.value)
})
onUnmounted(() => {
  clearInterval(tick)
  sizes?.disconnect()
})
const STANDING = 150
const scale = computed(() => {
  const span = size.value.w + size.value.h
  const s = Math.min((room.value.w - 32) / (span * 0.7072), (room.value.h - 24) / (span * 0.3536 + STANDING))
  return Math.max(0.3, Math.min(1.25, s))
})

/** How far below the stage's middle the floor's middle is drawn: what stands on it rises above it. */
const DROP = 30
/**
 * Where a point of the floor is drawn in the stage (the same turn and tilt as the floor's CSS transform).
 * Names and bubbles are laid over the floor there, under each figure's feet: they keep their size, no house hides
 * them, and they hide no house's name (over the heads they did).
 */
function project(x: number, y: number, z: number) {
  const dx = x - size.value.w / 2, dy = y - size.value.h / 2, s = scale.value
  return { x: room.value.w / 2 + s * (dx - dy) * Math.SQRT1_2, y: room.value.h / 2 + DROP + s * ((dx + dy) * Math.SQRT1_2 * 0.5 - z * 0.866) }
}
const tags = computed(() =>
  figures.value.map((f) => {
    const p = project(f.x, f.y, PLATE)
    // Kept inside the stage, whatever stands at its edge.
    return { m: f.m, x: Math.min(Math.max(p.x, 84), Math.max(84, room.value.w - 84)), y: Math.min(p.y + 5, room.value.h - 44) }
  }),
)

const HUES = 6
const hue = (m: Member | undefined) => `hue-${(m?.hue ?? 0) % HUES}`
const byId = computed(() => new Map(team.value.members.map((m) => [m.id, m])))
const roomTitle = (name: string) => (name === '/' ? (space.value?.name ?? '/') : name)
const elapsed = (m: Member) => (m.since ? fmtElapsed(Math.max(0, Math.round((now.value - m.since) / 1000))) : '')
const MOODS: Record<Member['mood'], string> = { working: 'Working', writing: 'Writing', waiting: 'Needs you', done: 'Done', idle: 'Resting', error: 'Error' }
/** The mark beside a figure's head. */
const MARKS: Partial<Record<Member['mood'], string>> = { waiting: '!', done: '✓', idle: 'z', error: '×' }

const deskTip = (d: Desk) => {
  const who = d.owners.map((id) => byId.value.get(id)?.name ?? id).join(', ')
  return `${d.path}\n${d.clash ? 'Edited by more than one agent lately: ' : 'Edited by '}${who}`
}
const memberTip = (m: Member) => `${m.name}\n${MOODS[m.mood]}${m.doing ? ` · ${m.doing}` : ''}${m.file ? `\n${m.file}` : ''}`
</script>

<template>
  <div class="team" :class="{ focused }" tabindex="0">
    <div v-if="!team.members.length" class="empty">
      <p>No agents in this space yet</p>
      <p class="dim">Open an agent (⌘T) and it shows up here</p>
    </div>
    <template v-else>
      <div ref="stage" class="stage">
        <div class="world" :style="{ width: `${size.w}px`, height: `${size.h}px`, transform: `scale(${scale}) rotateX(60deg) rotateZ(45deg)` }">
          <section v-for="p in plots" :key="p.room.name" class="room" :class="{ busy: p.busy, plain: p.plain }" :data-room="roomTitle(p.room.name)" :style="{ left: `${p.x}px`, top: `${p.y}px`, '--roof': p.roof }">
            <IsoBox class="plate" :w="PLOT" :d="PLOT" :h="PLATE" studs />
            <div class="on-plate">
              <template v-if="!p.plain">
                <IsoBox class="walls" :x="16" :y="16" :w="132" :d="104" :h="78">
                  <template #south>
                    <h3>{{ roomTitle(p.room.name) }}</h3>
                    <i class="door" /><i class="window" />
                  </template>
                </IsoBox>
                <!-- the roof: slabs stepping in to a ridge, a chimney on the last -->
                <IsoBox v-for="(r, k) in ROOF" :key="k" class="roof" :x="8" :y="r.y" :z="78 + k * 14" :w="148" :d="r.d" :h="14" studs />
                <IsoBox class="chimney" :x="112" :y="60" :z="120" :w="18" :d="18" :h="20" />
                <i class="walk" />
              </template>
              <template v-else>
                <IsoBox class="sign" :x="20" :y="70" :w="120" :d="8" :h="44">
                  <template #south><h3>{{ roomTitle(p.room.name) }}</h3></template>
                </IsoBox>
                <!-- a bench to wait on -->
                <IsoBox class="bench" :x="30" :y="118" :w="84" :d="6" :h="26" />
                <IsoBox class="bench" :x="30" :y="124" :w="84" :d="20" :h="12" />
              </template>
              <!-- a tree at the back, a street lamp at the front: lit while someone works here -->
              <IsoBox class="trunk" :x="236" :y="20" :w="12" :d="12" :h="18" />
              <IsoBox v-for="(t, k) in TREE" :key="`t${k}`" class="leaf" :x="242 - t / 2" :y="26 - t / 2" :z="18 + k * 15" :w="t" :d="t" :h="15" :studs="k === TREE.length - 1" />
              <IsoBox class="pole" :x="12" :y="252" :w="5" :d="5" :h="72" />
              <IsoBox class="lamp" :x="8" :y="248" :z="72" :w="13" :d="13" :h="9" />
              <IsoBox
                v-for="(d, i) in p.bricks"
                :key="d.path"
                class="desk"
                :class="[hue(byId.get(d.owners[0])), { clash: d.clash, active: d.active.length }]"
                :x="160"
                :y="56"
                :z="i * BRICK"
                :w="112"
                :d="40"
                :h="BRICK"
                :studs="i === p.bricks.length - 1"
                :title="deskTip(d)"
              >
                <template #south>
                  <span class="owners"><i v-for="id in d.owners" :key="id" :class="hue(byId.get(id))" /></span>
                  <span class="file">{{ d.name }}</span>
                  <span v-if="d.clash" class="flag">Clash</span>
                </template>
              </IsoBox>
              <div v-if="p.room.desks.length > MAX_DESKS" class="more">+{{ p.room.desks.length - MAX_DESKS }} more</div>
            </div>
          </section>

          <button
            v-for="f in figures"
            :key="f.m.id"
            class="figure"
            :class="[hue(f.m), f.m.mood]"
            :data-room="roomTitle(f.room)"
            :data-name="f.m.name"
            :style="{ translate: `${f.x}px ${f.y}px` }"
            :title="memberTip(f.m)"
            @click="focusPane(f.m.id)"
          >
            <span class="stand">
              <span class="upright">
                <span class="sprite">
                  <b v-if="MARKS[f.m.mood]" class="mark">{{ MARKS[f.m.mood] }}</b>
                  <svg viewBox="0 0 28 42" width="42" height="63" aria-hidden="true">
                    <ellipse class="shadow" cx="14" cy="40" rx="11" ry="2" />
                    <rect class="leg l" x="7" y="27" width="6.4" height="12" rx="1" /><rect class="leg r" x="14.6" y="27" width="6.4" height="12" rx="1" />
                    <rect class="arm l" x="2.4" y="15.5" width="4.4" height="11" rx="2" /><rect class="arm r" x="21.2" y="15.5" width="4.4" height="11" rx="2" />
                    <circle class="skin" cx="4.6" cy="27.4" r="2.1" /><circle class="skin" cx="23.4" cy="27.4" r="2.1" />
                    <path class="body" d="M7.6 15h12.8l1.6 12.6H6z" />
                    <rect class="badge" x="15" y="18" width="4" height="2.4" rx=".5" />
                    <rect class="skin" x="8" y="5" width="12" height="10" rx="3" />
                    <circle class="eye" cx="11.6" cy="10" r=".9" /><circle class="eye" cx="16.4" cy="10" r=".9" />
                    <path class="smile" d="M11.6 12.2q2.4 1.8 4.8 0" />
                    <path class="cap" d="M7.4 7.6V6a6.6 5 0 0113.2 0v1.6zM6 7.6h10.5v1.7H5.2z" />
                  </svg>
                </span>
              </span>
            </span>
          </button>
        </div>
        <!-- over the floor: who each figure is and what it is doing -->
        <button v-for="t in tags" :key="t.m.id" class="tag" :class="t.m.mood" :data-name="t.m.name" :style="{ left: `${t.x}px`, top: `${t.y}px` }" tabindex="-1" @click="focusPane(t.m.id)">
          <span class="name">{{ t.m.name }}</span>
          <span v-if="t.m.doing" class="bubble">{{ t.m.doing }}</span>
        </button>
      </div>

      <aside class="roster">
        <div v-if="team.clashes.length" class="alert">
          <b>{{ team.clashes.length === 1 ? '1 file' : `${team.clashes.length} files` }} edited by more than one agent</b>
          <span v-for="d in team.clashes" :key="d.path" class="path">{{ d.path }}</span>
        </div>
        <button v-for="m in team.members" :key="m.id" class="card" :class="[hue(m), m.mood]" @click="focusPane(m.id)">
          <span class="dot" />
          <span class="who">{{ m.name }}</span>
          <span class="state">{{ MOODS[m.mood] }}<template v-if="elapsed(m)"> · {{ elapsed(m) }}</template></span>
          <span v-if="m.doing" class="doing">{{ m.doing }}</span>
          <span v-if="m.edited.length" class="files">{{ m.edited.slice(0, 3).join(', ') }}<template v-if="m.edited.length > 3"> +{{ m.edited.length - 3 }}</template></span>
        </button>
      </aside>
    </template>
  </div>
</template>

<style scoped>
.team {
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 240px;
  grid-template-rows: minmax(0, 1fr) auto;
  background: var(--ink);
  container-type: size;
  outline: none;
  /* The colours agents wear: far apart in hue, alike in weight, readable on every theme's ground. */
  --hue-0: oklch(72% 0.14 250);
  --hue-1: oklch(74% 0.15 60);
  --hue-2: oklch(72% 0.14 155);
  --hue-3: oklch(70% 0.16 330);
  --hue-4: oklch(78% 0.13 100);
  --hue-5: oklch(70% 0.13 200);
}
.hue-0 { --me: var(--hue-0); }
.hue-1 { --me: var(--hue-1); }
.hue-2 { --me: var(--hue-2); }
.hue-3 { --me: var(--hue-3); }
.hue-4 { --me: var(--hue-4); }
.hue-5 { --me: var(--hue-5); }

.empty {
  grid-column: 1 / -1;
  place-self: center;
  text-align: center;
  color: var(--dim);
}
.empty p { margin: 0; }
.empty .dim { color: var(--faint); font-size: 12px; }

/* ── the floor: a plane tilted back and turned a quarter, everything on it standing up from it ── */
.stage {
  position: relative;
  overflow: hidden;
  background: radial-gradient(ellipse at 50% 55%, color-mix(in srgb, var(--raised) 70%, var(--ink)), var(--ink) 75%);
}
.world {
  position: absolute;
  left: 50%;
  /* Lower than the middle: what stands on the floor rises above it (DROP). */
  top: calc(50% + 30px);
  translate: -50% -50%;
  transform-style: preserve-3d;
}
.room, .on-plate {
  position: absolute;
  width: 280px;
  height: 280px;
  transform-style: preserve-3d;
}
.on-plate { inset: 0; transform: translateZ(8px); }
.plate { --c: #e3e6eb; }
.walls { --c: #f6f4ee; }
.roof { --c: var(--roof); }
.sign { --c: #2a2f3a; }
.chimney { --c: #8c919c; }
.bench { --c: #a8743f; }
.trunk { --c: #7a4a2a; }
.leaf { --c: #3f9b68; }
.pole { --c: #23262e; }
.lamp { --c: #efece2; }
.room.busy .lamp { --c: #ffe08a; filter: drop-shadow(0 0 10px rgb(255 214 107 / 0.9)); }
/* Smooth tiles from the door to the road. */
.walk {
  position: absolute;
  left: 36px;
  top: 120px;
  width: 34px;
  height: 160px;
  transform: translateZ(0.5px);
  background: linear-gradient(#d2d6dd 1px, transparent 1px) 0 0 / 100% 32px, #f4f5f7;
}

/* The house's front: its name on a band, a door, a window that is lit while someone works inside. */
h3 {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  margin: 0;
  padding: 2px 6px;
  font: 800 13px/1.5 var(--mono);
  letter-spacing: 0.02em;
  text-align: center;
  color: #fff;
  background: var(--roof, #2a2f3a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sign h3 { top: 10px; background: none; }
.door, .window { position: absolute; bottom: 0; }
.door { left: 22px; width: 30px; height: 48px; background: #e4572e; border-radius: 2px 2px 0 0; }
.window { left: 74px; bottom: 16px; width: 44px; height: 30px; background: #2b4a78; outline: 3px solid #fff; outline-offset: -1px; }
.room.busy .window { background: #ffd66b; box-shadow: 0 0 14px 4px rgb(255 214 107 / 0.55); animation: lamp 2.4s ease-in-out infinite alternate; }
@keyframes lamp { to { background: #ffe9a8; } }

/* A file an agent edited: a brick in its colour, its name on the side facing us. */
.desk { --c: var(--me); }
.desk.clash { --c: #d8402f; }
.desk :deep(.south) {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 5px;
  font: 700 11px/1 var(--mono);
  color: #14161c;
  white-space: nowrap;
  box-shadow: inset 0 -1px 0 rgb(0 0 0 / 0.25);
}
.desk.clash :deep(.south) { color: #fff; }
.desk.active :deep(.top) { animation: glow 1s ease-in-out infinite alternate; }
@keyframes glow { to { filter: brightness(1.35); } }
.file { overflow: hidden; text-overflow: ellipsis; }
.owners { display: flex; gap: 1px; }
.owners i { width: 5px; height: 11px; background: var(--me); outline: 1px solid rgb(0 0 0 / 0.35); }
.flag { margin-left: auto; font-size: 9px; }
.more { position: absolute; left: 160px; top: 104px; font: 700 11px/1 var(--mono); color: #5d6472; }

/* ── a figure: a point on the floor, with the figure standing up from it, facing us ── */
.figure {
  all: unset;
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  cursor: pointer;
  transform: translateZ(8px);
  transform-style: preserve-3d;
  /* The walk to another plot. */
  transition: translate 1.1s ease-in-out;
}
.stand {
  position: absolute;
  left: 0;
  top: 0;
  /* Undoes the floor's tilt and turn. */
  transform: rotateZ(-45deg) rotateX(-60deg);
  transform-origin: 0 0;
}
.upright {
  position: absolute;
  bottom: 0;
  left: 0;
  translate: -50% 0;
  display: grid;
  justify-items: center;
  gap: 3px;
  width: max-content;
}
.figure:focus-visible .sprite, .figure:hover .sprite { filter: brightness(1.12); }
.sprite { position: relative; display: block; line-height: 0; }
.shadow { fill: rgb(0 0 0 / 0.22); }
.skin { fill: #f1c9a5; }
.eye { fill: #1c1c22; }
.smile { fill: none; stroke: #1c1c22; stroke-width: 0.8; stroke-linecap: round; }
.body { fill: var(--me); }
.arm { fill: color-mix(in srgb, var(--me) 82%, #000); }
.cap { fill: color-mix(in srgb, var(--me) 62%, #000); }
.badge { fill: #fff; }
.leg { fill: #1f2a44; }
.tag {
  all: unset;
  position: absolute;
  translate: -50% 0;
  display: grid;
  justify-items: center;
  gap: 2px;
  cursor: pointer;
  /* Walks along with its figure. */
  transition: left 1.1s ease-in-out, top 1.1s ease-in-out;
}
.name {
  max-width: 150px;
  padding: 0 6px;
  font: 700 10px/1.7 var(--ui);
  color: #fff;
  background: rgb(20 22 28 / 0.82);
  border-radius: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bubble {
  max-width: 160px;
  padding: 2px 8px;
  font: 10px/1.6 var(--ui);
  color: #14161c;
  background: #fff;
  border-radius: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tag.waiting .bubble { background: #ffc94a; }
.tag.idle { opacity: 0.75; }
.mark {
  position: absolute;
  top: 0;
  left: calc(100% - 2px);
  min-width: 16px;
  padding: 0 3px;
  font: 800 12px/16px var(--mono);
  text-align: center;
  border-radius: 3px;
  color: #14161c;
  background: #cfd3da;
}
.waiting .mark { background: #ffc94a; animation: hop 0.6s steps(2) infinite; }
.done .mark { background: #7fd08a; }
.error .mark { background: #e5604f; color: #fff; }
.idle .mark { background: none; color: var(--dim); animation: doze 2.4s ease-in-out infinite; }
.idle .sprite svg { opacity: 0.6; }

/* At work: a bob, arms and legs in step. */
.working .sprite svg, .writing .sprite svg { animation: bob 0.5s steps(2) infinite; }
.working .leg.l, .working .arm.r { animation: step 0.5s steps(2) infinite; }
.working .leg.r, .working .arm.l { animation: step 0.5s steps(2) infinite reverse; }
.writing .arm { animation: step 0.25s steps(2) infinite; }
@keyframes bob { 50% { transform: translateY(-1.5px); } }
@keyframes step { 50% { transform: translateY(-1px); } }
@keyframes hop { 50% { transform: translateY(-3px); } }
@keyframes doze { 50% { transform: translate(3px, -4px); opacity: 0.4; } }

/* ── the roster ── */
.roster {
  overflow: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-left: 1px solid var(--line);
  background: var(--ground);
}
.alert {
  display: grid;
  gap: 2px;
  padding: 8px 10px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--bright);
  border: 1px solid var(--red);
  border-left-width: 4px;
  border-radius: var(--radius);
}
.alert .path { font-family: var(--mono); color: var(--text); overflow-wrap: anywhere; }
.card {
  all: unset;
  display: grid;
  grid-template-columns: 10px minmax(0, 1fr);
  gap: 1px 8px;
  padding: 8px 10px;
  cursor: pointer;
  border: 1px solid var(--line);
  border-left: 4px solid var(--me);
  border-radius: var(--radius);
  background: var(--raised);
}
.card:hover, .card:focus-visible { border-color: var(--line-strong); border-left-color: var(--me); }
.card > :not(.dot, .who) { grid-column: 2; }
.dot { align-self: start; margin-top: 7px; width: 8px; height: 8px; border-radius: 50%; background: var(--faint); }
.card.working .dot, .card.writing .dot { background: var(--accent); animation: pulse 1s ease-in-out infinite alternate; }
.card.waiting .dot { background: var(--warn); }
.card.done .dot { background: var(--green); }
.card.error .dot { background: var(--red); }
@keyframes pulse { to { opacity: 0.35; } }
.who { font-weight: 600; font-size: 12px; color: var(--bright); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.state { font-size: 11px; color: var(--dim); }
.card.waiting .state { color: var(--warn); }
.doing, .files { font-size: 11px; line-height: 1.5; color: var(--text); overflow-wrap: anywhere; }
/* What it is doing may be long (a command): two lines of it. The files are few and all shown. */
.doing { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.files { font-family: var(--mono); color: var(--faint); }

/* A narrow pane: the roster goes under the floor. */
@container (max-width: 1000px) {
  .stage { grid-column: 1 / -1; }
  .roster { grid-column: 1 / -1; flex-flow: row wrap; align-items: stretch; border-left: 0; border-top: 1px solid var(--line); max-height: 230px; }
  .roster > * { flex: 1 1 200px; }
}

@media (prefers-reduced-motion: reduce) {
  .team * { animation: none !important; transition: none !important; }
}
</style>
