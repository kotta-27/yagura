// The Team pane: who in a space is doing what, drawn as a floor. Folders are rooms, the files
// agents work on are desks in them, and each agent stands in the room of the file it touched last.
// Read from each agent's conversation (its tool calls), so nothing more has to be reported.
import { agentDoing, eachTool, isBusy, lastRequest } from './agent.ts'
import type { Agent } from './agent.ts'

/** How an agent is drawn: at work, writing its answer, waiting for the user, done unseen, resting, or broken. */
export type Mood = 'working' | 'writing' | 'waiting' | 'done' | 'idle' | 'error'

export interface Desk {
  /** The file, from the space's folder (or as given, when outside it). */
  path: string
  name: string
  /** Who edited it, in the order they first did. */
  owners: string[]
  /** Who is editing it right now (a call still running or waiting for approval). */
  active: string[]
  /** Edited by more than one agent lately: they may overwrite each other. */
  clash: boolean
  /** When it was last edited (ms); 0 when unknown. */
  at: number
}

export interface Member {
  id: string
  name: string
  mood: Mood
  /** What it is doing, in a line; '' when resting. */
  doing: string
  /** The room it stands in, and the file there it touched last. */
  room: string
  file: string | null
  /** Which of the member colours it wears (its place among the space's agents). */
  hue: number
  /** Files it has edited, latest first. */
  edited: string[]
  /** When its turn began (ms), while it works. */
  since: number | null
}

export interface Room {
  name: string
  desks: Desk[]
  members: Member[]
}

export interface Team {
  rooms: Room[]
  members: Member[]
  /** Files more than one agent edited lately. */
  clashes: Desk[]
}

/** Where agents with nothing touched yet stand. */
export const LOBBY = 'Lobby'
/** Files outside the space's folder. */
export const OUTSIDE = 'Elsewhere'
/** Edits older than this no longer count as two agents working on the same file. */
export const CLASH_WINDOW = 30 * 60_000
/** Desks shown in a room at most (the latest; the rest are counted). */
export const MAX_DESKS = 6

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const READS = new Set(['Read'])

/** A path from the space's folder; null when it lies outside. */
function within(path: string, cwd: string): string | null {
  if (!path.startsWith('/')) return path.replace(/^\.\//, '')
  return path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : null
}

/** The room a file is in: its folder, two levels deep at most (app/src, bridge/src); the top of the space is "/". */
export function roomOf(path: string, cwd: string): string {
  const rel = within(path, cwd)
  if (rel === null) return OUTSIDE
  const dirs = rel.split('/').slice(0, -1)
  return dirs.length ? dirs.slice(0, 2).join('/') : '/'
}

const moodOf = (a: Agent): Mood =>
  a.phase === 'error' ? 'error' : a.phase === 'waiting' ? 'waiting' : a.phase === 'responding' ? 'writing' : isBusy(a) ? 'working' : a.unread ? 'done' : 'idle'

/** A short name for an agent: what it is working on. */
export const memberName = (a: Agent) => a.summary || lastRequest(a) || 'Agent'

/**
 * The floor of a space: its agents (in pane order), the rooms they and their files are in.
 * `cwd` is the space's folder, `now` the time (ms), `home` the user's folder (for wording paths).
 */
export function teamOf(agents: Agent[], cwd: string, home: string, now: number): Team {
  const desks = new Map<string, Desk & { edits: Map<string, number> }>()
  const members: Member[] = agents.map((a, i) => {
    let last: string | null = null
    const edited: string[] = []
    eachTool(a.entries, (t) => {
      const path = String(t.input.file_path ?? t.input.notebook_path ?? '')
      if (!path || !(EDITS.has(t.name) || READS.has(t.name))) return
      last = path
      if (!EDITS.has(t.name) || t.status === 'err') return
      const key = within(path, cwd) ?? path
      if (!edited.includes(key)) edited.push(key)
      let d = desks.get(key)
      if (!d) desks.set(key, (d = { path: key, name: key.split('/').pop() ?? key, owners: [], active: [], clash: false, at: 0, edits: new Map() }))
      if (!d.owners.includes(a.id)) d.owners.push(a.id)
      if (t.status === 'running' && !d.active.includes(a.id)) d.active.push(a.id)
      // An edit with no time on it (a conversation from before the app last quit) is old.
      const at = t.endedAt ?? t.startedAt ?? 0
      d.edits.set(a.id, Math.max(d.edits.get(a.id) ?? 0, t.status === 'running' ? now : at))
      d.at = Math.max(d.at, at)
    })
    const mood = moodOf(a)
    return {
      id: a.id,
      name: memberName(a),
      mood,
      doing: mood === 'idle' || mood === 'done' ? '' : mood === 'error' ? 'Stopped with an error' : agentDoing(a, home),
      room: last ? roomOf(last, cwd) : LOBBY,
      file: last ? (within(last, cwd) ?? last) : null,
      hue: i,
      edited: edited.reverse(),
      since: isBusy(a) || a.phase === 'waiting' ? a.turnStarted : null,
    }
  })

  for (const d of desks.values()) {
    const recent = [...d.edits.values()].filter((at) => now - at <= CLASH_WINDOW)
    d.clash = recent.length > 1
  }
  const all: Desk[] = [...desks.values()].map(({ edits: _edits, ...d }) => d)

  const names = new Set<string>([...members.map((m) => m.room), ...all.map((d) => roomOf(d.path, cwd))])
  // The lobby first, then rooms by name, files elsewhere last.
  const order = (n: string) => (n === LOBBY ? 0 : n === OUTSIDE ? 2 : 1)
  const rooms: Room[] = [...names]
    .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map((name) => ({
      name,
      // Clashing and active desks first, then the latest: those are what the room is for.
      desks: all
        .filter((d) => roomOf(d.path, cwd) === name)
        .sort((a, b) => Number(b.clash) - Number(a.clash) || b.active.length - a.active.length || b.at - a.at || a.path.localeCompare(b.path)),
      members: members.filter((m) => m.room === name),
    }))
  return { rooms, members, clashes: all.filter((d) => d.clash).sort((a, b) => a.path.localeCompare(b.path)) }
}
