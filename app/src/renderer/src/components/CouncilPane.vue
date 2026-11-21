<script setup lang="ts">
// A question put to a council: a few members that each hold a stance (cautious, bold, the user's side) answer
// alone, then answer each other, and their votes are counted. Each member is a flat shape of its own — round,
// spiky, wavy — that stirs while it thinks and reaches out to the member it rebuts. Under the shapes: what
// each one said and what it rests on. The user decides; the council shows where the stances part.
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { fmtElapsed, shortPath } from '../agent'
import { blobPath, councilRunning, standing, verdictText, VOTE_NAMES } from '../council'
import type { CouncilMember } from '../council'
import { askCouncil, endCouncil, state } from '../store'
import type { Pane } from '../store'

const props = defineProps<{ pane: Pane; focused: boolean }>()
const council = computed(() => props.pane.council!)
const running = computed(() => councilRunning(council.value))

const draft = ref('')
const input = ref<HTMLTextAreaElement>()
function ask() {
  const q = draft.value.trim()
  if (!q || running.value) return
  askCouncil(props.pane, q)
  draft.value = ''
}
function onKey(e: KeyboardEvent) {
  // Enter asks; while a conversion is being composed (Japanese input) it confirms that instead.
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  ask()
}

const now = ref(Date.now())
let tick: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  tick = setInterval(() => (now.value = Date.now()), 1000)
  if (props.focused && council.value.phase === 'idle') input.value?.focus()
})
onUnmounted(() => clearInterval(tick))
const elapsed = computed(() => {
  const c = council.value
  return c.startedAt ? fmtElapsed(Math.max(0, Math.round(((c.endedAt ?? now.value) - c.startedAt) / 1000))) : ''
})
const PHASES = { idle: '', opening: 'First answers, each alone', rebuttal: 'Answering each other', done: 'Done', stopped: 'Stopped', error: 'Failed' }

// ── the floor: the members in a ring, in a box of 600 × 400 ──
const R = 80
const seats = computed(() => {
  const list = council.value.members
  return list.map((m, i) => {
    // From the upper left round: three sit as a triangle with its point down.
    const a = -Math.PI * 0.82 + (i / Math.max(1, list.length)) * Math.PI * 2 * (list.length === 3 ? 0.985 : 1)
    const [x, y] = list.length === 3 ? [[118, 118], [482, 118], [300, 306]][i] : [300 + Math.cos(a) * 190, 200 + Math.sin(a) * 120]
    return { m, x, y, poses: [0, 1, 2].map((p) => blobPath(m.shape, m.id, p, R)) }
  })
})
const seatOf = (id: string) => seats.value.find((s) => s.m.id === id)
/** What one member holds against another: an arm from its shape to the other's, pointed at the far end. */
const arms = computed(() =>
  seats.value.flatMap((from) =>
    (from.m.final?.rebuttals ?? []).flatMap((r, k) => {
      const to = seatOf(r.to)
      if (!to) return []
      const dx = to.x - from.x, dy = to.y - from.y, len = Math.hypot(dx, dy) || 1
      const ux = dx / len, uy = dy / len
      // From inside its own shape to the other's edge.
      const tip = [to.x - ux * (R * 0.78), to.y - uy * (R * 0.78)]
      // Bowed away from the middle of the floor, where the verdict is shown, and two arms between the same pair apart.
      const half = [(from.x + tip[0]) / 2, (from.y + tip[1]) / 2]
      const out = (half[0] - 300) * -uy + (half[1] - 190) * ux >= 0 ? 1 : -1
      const bow = (44 + k * 14) * out
      const mid = [half[0] - uy * bow, half[1] + ux * bow]
      const w = 20
      return [{ key: `${from.m.id}>${r.to}:${k}`, from: from.m, d: `M${from.x - uy * w} ${from.y + ux * w}Q${mid[0]} ${mid[1]} ${tip[0]} ${tip[1]}Q${mid[0]} ${mid[1]} ${from.x + uy * w} ${from.y - ux * w}Z`, tip: r.point }]
    }),
  ),
)

const voteOf = (m: CouncilMember) => standing(m)?.vote ?? null
const counted = (m: CouncilMember) => !council.value.verdict?.ungrounded.includes(m.id)
const nameOf = (id: string) => council.value.members.find((m) => m.id === id)?.name ?? id
const reading = (m: CouncilMember) => (m.reading ? shortPath(m.reading, props.pane.cwd, state.home) : '')
/** The same, short enough to stand inside a shape: a file by its name alone, a search cut off. */
function readingShort(m: CouncilMember) {
  const what = m.searching ? m.reading : (m.reading.split('/').pop() ?? '')
  return what.length > 20 ? `${what.slice(0, 19)}…` : what
}
/** What a member is at, in a few words (`short`: to fit its shape). */
const word = (m: CouncilMember, short = false) =>
  m.state === 'thinking' ? (reading(m) ? `${m.searching ? 'Searching' : 'Reading'} ${short ? readingShort(m) : reading(m)}` : 'Thinking…') : m.state === 'failed' ? 'No answer' : voteOf(m) ? VOTE_NAMES[voteOf(m)!] : ''
</script>

<template>
  <div class="council" :class="{ focused }">
    <form class="ask" @submit.prevent="ask">
      <textarea
        ref="input"
        v-model="draft"
        rows="1"
        :placeholder="council.question ? 'Ask the council another question' : 'Ask the council a question: should we …?'"
        :disabled="running"
        @keydown="onKey"
      />
      <button v-if="running" type="button" class="btn" @click="endCouncil(pane)">Stop</button>
      <button v-else class="btn primary" :disabled="!draft.trim()">Ask</button>
    </form>

    <div v-if="council.phase === 'idle'" class="empty">
      <p>Three members, each with a stance of its own, answer your question</p>
      <p class="dim">Cautious, Bold and User's side read the project, answer alone, then answer each other. You get the count, what each rests on, and where they part.</p>
    </div>

    <template v-else>
      <header class="head">
        <p class="question">{{ council.question }}</p>
        <p class="phase" :class="council.phase">{{ PHASES[council.phase] }}<template v-if="elapsed"> · {{ elapsed }}</template><template v-if="council.message"> · {{ council.message }}</template></p>
      </header>

      <svg class="floor" viewBox="0 0 600 400" role="img" :aria-label="`The council on: ${council.question}`">
        <path v-for="a in arms" :key="a.key" class="arm" :class="a.from.shape" :d="a.d"><title>{{ a.from.name }}: {{ a.tip }}</title></path>
        <g v-for="s in seats" :key="s.m.id" class="member" :class="[s.m.shape, s.m.state, voteOf(s.m), { uncounted: !counted(s.m) }]" :data-member="s.m.id" :transform="`translate(${s.x} ${s.y})`">
          <path class="shape" :d="s.poses[0]">
            <!-- It stirs: slowly at rest, fast while it thinks. -->
            <animate attributeName="d" :dur="s.m.state === 'thinking' ? '1.3s' : '9s'" repeatCount="indefinite" :values="[...s.poses, s.poses[0]].join(';')" calcMode="spline" keyTimes="0;0.33;0.66;1" keySplines="0.4 0 0.6 1;0.4 0 0.6 1;0.4 0 0.6 1" />
          </path>
          <text class="name" y="-6">{{ s.m.name }}</text>
          <text class="word" y="14">{{ word(s.m, true) }}</text>
          <text v-if="s.m.final?.changed" class="changed" y="32">Changed its vote</text>
        </g>
        <g v-if="council.verdict" class="verdict" :class="council.verdict.outcome" transform="translate(300 176)">
          <rect x="-92" y="-18" width="184" height="36" rx="18" />
          <text y="5">{{ verdictText(council.verdict) }}</text>
        </g>
      </svg>

      <div v-if="council.verdict?.conditions.length" class="note">
        <b>In favour only if</b>
        <span v-for="c in council.verdict.conditions" :key="c.member">{{ nameOf(c.member) }}: {{ c.condition }}</span>
      </div>
      <div class="said">
        <article v-for="m in council.members" :key="m.id" class="card" :class="[m.shape, m.state]">
          <h3>
            {{ m.name }}
            <span v-if="m.first && m.final?.changed" class="vote was">{{ VOTE_NAMES[m.first.vote] }}</span>
            <span v-if="voteOf(m)" class="vote" :class="voteOf(m)">{{ VOTE_NAMES[voteOf(m)!] }}</span>
            <span v-if="council.verdict && !counted(m) && standing(m)" class="vote off" title="None of its reasons names something that can be checked">Not counted</span>
          </h3>
          <p v-if="m.state === 'failed'" class="dim">No answer: {{ m.message }}</p>
          <p v-else-if="!standing(m)" class="dim">{{ m.state === 'thinking' ? word(m) : 'Waiting' }}</p>
          <template v-else>
            <p class="claim">{{ standing(m)!.claim }}</p>
            <p v-if="standing(m)!.condition" class="if">If: {{ standing(m)!.condition }}</p>
            <ul class="reasons">
              <li v-for="(r, i) in standing(m)!.reasons" :key="i">{{ r.point }}<code v-if="r.evidence">{{ r.evidence }}</code><em v-else>No evidence</em></li>
            </ul>
            <ul v-if="m.final?.rebuttals.length" class="rebuttals">
              <li v-for="(r, i) in m.final.rebuttals" :key="i"><b>To {{ nameOf(r.to) }}</b>{{ r.point }}</li>
            </ul>
            <p v-if="m.final && running" class="dim">Final answer</p>
            <p v-else-if="!m.final && council.phase === 'rebuttal'" class="dim">{{ m.state === 'thinking' ? `First answer · ${word(m)}` : 'First answer' }}</p>
          </template>
        </article>
      </div>
    </template>
  </div>
</template>

<style scoped>
.council {
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--ink);
  overflow: auto;
  container-type: inline-size;
  /* What each shape wears. */
  --round: oklch(72% 0.13 245);
  --spiky: oklch(74% 0.16 55);
  --wavy: oklch(73% 0.14 155);
}
.round { --me: var(--round); }
.spiky { --me: var(--spiky); }
.wavy { --me: var(--wavy); }

.ask {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
}
.ask textarea {
  flex: 1;
  min-width: 0;
  field-sizing: content;
  max-height: 8lh;
  resize: none;
  padding: 6px 10px;
  background: var(--ground);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius);
  outline: none;
  user-select: text;
}
.ask textarea:focus { border-color: var(--accent); }

.empty { margin: auto; padding: 24px; max-width: 460px; text-align: center; color: var(--dim); }
.empty p { margin: 0 0 6px; }
.dim { color: var(--faint); font-size: 12px; }

.head { padding: 12px 14px 0; }
.question { margin: 0; font-weight: 600; color: var(--bright); white-space: pre-wrap; user-select: text; }
.phase { margin: 2px 0 0; font-size: 11px; color: var(--dim); }
.phase.opening, .phase.rebuttal { color: var(--accent); }
.phase.error { color: var(--red); }

/* ── the floor ── */
.floor { display: block; width: 100%; max-width: 760px; max-height: 52cqh; margin: 0 auto; flex: none; }
.shape { fill: var(--me); transition: fill 0.4s, opacity 0.4s; }
.member.waiting .shape { opacity: 0.35; }
.member.failed .shape { fill: var(--faint); opacity: 0.5; }
/* Its vote was not counted: paler, with a broken outline. */
.member.uncounted .shape { fill: color-mix(in oklab, var(--me) 50%, #8a8f99); stroke: #14161c; stroke-width: 2; stroke-dasharray: 7 6; }
.member text { text-anchor: middle; fill: #14161c; pointer-events: none; }
.name { font: 800 15px var(--ui); }
.word { font: 600 12px var(--ui); }
.changed { font: 600 10px var(--ui); opacity: 0.75; }
.member.thinking .word { font-weight: 500; font-size: 10.5px; }
.arm { fill: color-mix(in oklab, var(--me) 82%, #000); }
.verdict rect { fill: var(--bright); stroke: var(--ink); stroke-width: 3; }
.verdict text { text-anchor: middle; font: 800 14px var(--ui); fill: var(--ink); }
.verdict.for rect { fill: var(--green); }
.verdict.against rect { fill: var(--red); }
.verdict.against text { fill: #fff; }

/* ── what each said ── */
.said {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
  padding: 4px 12px 14px;
  align-items: start;
}
.note {
  margin: 4px 12px 6px;
  display: grid;
  gap: 2px;
  padding: 8px 10px;
  font-size: 12px;
  border: 1px solid var(--warn);
  border-left-width: 4px;
  border-radius: var(--radius);
  user-select: text;
}
.card {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-top: 4px solid var(--me);
  border-radius: var(--radius);
  background: var(--raised);
  user-select: text;
  min-width: 0;
  overflow-wrap: anywhere;
}
.card h3 { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 6px; font-size: 13px; color: var(--bright); }
.vote { padding: 0 7px; font: 600 11px/1.7 var(--ui); border-radius: 999px; color: var(--ink); background: var(--dim); }
.vote.for, .vote.conditional { background: var(--green); }
.vote.against { background: var(--red); color: #fff; }
.vote.was { background: none; color: var(--faint); text-decoration: line-through; padding: 0; }
.vote.off { background: none; color: var(--warn); outline: 1px solid var(--warn); }
.card p { margin: 0 0 6px; }
.claim { color: var(--bright); }
.if { font-size: 12px; color: var(--warn); }
.reasons, .rebuttals { margin: 0 0 6px; padding: 0; list-style: none; display: grid; gap: 6px; font-size: 12px; }
.reasons li { padding-left: 10px; border-left: 2px solid var(--line-strong); }
.reasons code { display: block; margin-top: 1px; font: 11px/1.5 var(--mono); color: var(--dim); overflow-wrap: anywhere; }
.reasons em { display: block; font-size: 11px; color: var(--warn); }
.rebuttals li { padding: 6px 8px; background: var(--ground); border-radius: var(--radius); }
.rebuttals b { display: block; font-size: 11px; color: var(--dim); }

@media (prefers-reduced-motion: reduce) {
  .shape animate { display: none; }
}
</style>
