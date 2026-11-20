// The Council pane's state: a question put to a few members that each hold a stance, as the bridge
// reports it step by step (bridge/src/council.ts, runCouncil in main.ts), and the shapes the members
// are drawn with. Kept on the pane, so a council stays readable after the app is reopened.
import type { Opinion, Reply, Shape, Verdict, Vote } from '../../../../bridge/src/council.ts'

export type { Opinion, Reply, Shape, Verdict, Vote }

export interface CouncilMember {
  id: string
  name: string
  shape: Shape
  /** waiting: its turn has not come; thinking: reading and answering; said: answered this round; failed: gave no answer. */
  state: 'waiting' | 'thinking' | 'said' | 'failed'
  /** What it is reading right now, while thinking: a file (Read), or what it searches for (Grep, Glob). */
  reading: string
  searching: boolean
  first: Opinion | null
  final: Reply | null
  /** Why it failed. */
  message: string
}

export interface Council {
  question: string
  /** idle: nothing asked yet; opening: first answers; rebuttal: answers to each other; then done, stopped or error. */
  phase: 'idle' | 'opening' | 'rebuttal' | 'done' | 'stopped' | 'error'
  members: CouncilMember[]
  verdict: Verdict | null
  message: string
  startedAt: number | null
  endedAt: number | null
}

export const newCouncil = (): Council => ({ question: '', phase: 'idle', members: [], verdict: null, message: '', startedAt: null, endedAt: null })

export const councilRunning = (c: Council) => c.phase === 'opening' || c.phase === 'rebuttal'

/** Takes in one step the bridge reports. */
export function applyCouncil(c: Council, ev: any, now = Date.now()) {
  const member = c.members.find((m) => m.id === ev.member)
  switch (ev.at) {
    case 'start':
      Object.assign(c, newCouncil(), {
        question: String(ev.question ?? ''),
        phase: 'opening',
        startedAt: now,
        members: (ev.members ?? []).map((m: any): CouncilMember => ({ id: m.id, name: m.name, shape: m.shape, state: 'waiting', reading: '', searching: false, first: null, final: null, message: '' })),
      })
      break
    case 'reading':
      if (member && member.state === 'thinking') Object.assign(member, { reading: String(ev.what ?? ''), searching: ev.tool !== 'Read' })
      break
    case 'opening':
    case 'rebuttal':
      if (!member || !councilRunning(c)) break
      c.phase = ev.at
      member.state = ev.state
      member.reading = ''
      if (ev.state === 'failed') member.message = String(ev.message ?? '')
      if (ev.state === 'said' && ev.at === 'opening') member.first = ev.opinion
      if (ev.state === 'said' && ev.at === 'rebuttal') member.final = ev.opinion
      break
    case 'verdict':
      c.verdict = ev.verdict
      c.phase = 'done'
      c.endedAt = now
      break
    case 'stopped':
      if (councilRunning(c)) stopCouncil(c, now)
      break
    case 'error':
      stopCouncil(c, now)
      c.phase = 'error'
      c.message = String(ev.message ?? '')
      break
  }
}

/** Ends a council under way where it stands: members still thinking are left without an answer. */
export function stopCouncil(c: Council, now = Date.now()) {
  c.phase = 'stopped'
  c.endedAt = now
  for (const m of c.members) if (m.state === 'thinking' || m.state === 'waiting') Object.assign(m, { state: m.first ? 'said' : 'waiting', reading: '' })
}

/** A member's vote as it stands: its final answer, else its first. */
export const standing = (m: CouncilMember): Opinion | null => m.final ?? m.first

export const VOTE_NAMES: Record<Vote, string> = { for: 'For', against: 'Against', conditional: 'For, if…' }

/** The verdict in a line: "In favour, 2 to 1", "Against, 2 to 1", "Split, 1 to 1". */
export function verdictText(v: Verdict): string {
  const yes = v.tally.for + v.tally.conditional, no = v.tally.against
  if (!yes && !no) return 'No vote counted'
  const [a, b] = v.outcome === 'against' ? [no, yes] : [yes, no]
  return `${v.outcome === 'for' ? 'In favour' : v.outcome === 'against' ? 'Against' : 'Split'}, ${a} to ${b}`
}

// ── shapes ──────────────────────────────────────────────────

/** Numbers that look random and are the same for the same seed. */
function rng(seed: string) {
  let h = 1779033703
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 3432918353)
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    h ^= h >>> 16
    return (h >>> 0) / 4294967296
  }
}

const n1 = (v: number) => Math.round(v * 10) / 10

/**
 * A member's outline round (0, 0), about `r` across each way: round is a soft blob, wavy a looser one with
 * deep bays, spiky a star. `pose` picks one of the outlines a shape moves between: every pose of a shape has
 * the same commands, so one can be animated into another.
 */
export function blobPath(shape: Shape, seed: string, pose: number, r = 100): string {
  const rand = rng(`${seed}/${pose}`)
  if (shape === 'spiky') {
    const tips = 9
    const pts = Array.from({ length: tips * 2 }, (_, i) => {
      const a = (i / (tips * 2)) * Math.PI * 2 + (rand() - 0.5) * 0.12
      const d = r * (i % 2 ? 0.56 + rand() * 0.1 : 0.88 + rand() * 0.14)
      return [Math.cos(a) * d, Math.sin(a) * d]
    })
    return `M${pts.map((p) => `${n1(p[0])} ${n1(p[1])}`).join('L')}Z`
  }
  const count = shape === 'round' ? 8 : 7
  const [low, span] = shape === 'round' ? [0.84, 0.14] : [0.62, 0.4]
  const pts = Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2 + (rand() - 0.5) * (shape === 'round' ? 0.1 : 0.3)
    const d = r * (low + rand() * span)
    return [Math.cos(a) * d, Math.sin(a) * d]
  })
  // A smooth closed curve through the points (Catmull-Rom, as cubic Béziers).
  const at = (i: number) => pts[(i + count) % count]
  let d = `M${n1(pts[0][0])} ${n1(pts[0][1])}`
  for (let i = 0; i < count; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    d += `C${n1(p1[0] + (p2[0] - p0[0]) / 6)} ${n1(p1[1] + (p2[1] - p0[1]) / 6)} ${n1(p2[0] - (p3[0] - p1[0]) / 6)} ${n1(p2[1] - (p3[1] - p1[1]) / 6)} ${n1(p2[0])} ${n1(p2[1])}`
  }
  return d + 'Z'
}
