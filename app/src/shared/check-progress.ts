// How far a run of the check scenarios has come (scripts/check.mjs writes it to /tmp/yagura-check/progress.json
// as it goes), as the status bar shows it: an agent, or a verifier it started, may be running the scenarios in
// the background for minutes, and this says where that stands.

export interface CheckProgress {
  pid: number
  startedAt: number
  endedAt: number | null
  total: number
  done: number
  failed: string[]
  running: string[]
  /** What kind of run it is, when not the plain one: "Skewed", "Mapping". */
  note: string
}

/** How long a finished run's result stays in the status bar. */
export const CHECK_SHOWN_AFTER = 60_000

/**
 * The progress worth showing, from the file's text: null when there is none, when the run ended a while ago,
 * or when it never ended but its process is gone (stopped half-way).
 */
export function readProgress(text: string | null, now: number, alive: (pid: number) => boolean): CheckProgress | null {
  if (!text) return null
  let p: Partial<CheckProgress>
  try {
    p = JSON.parse(text)
  } catch {
    // Read while being written: the next look gets it whole.
    return null
  }
  if (typeof p.total !== 'number' || typeof p.done !== 'number' || !p.total) return null
  const endedAt = typeof p.endedAt === 'number' ? p.endedAt : null
  if (endedAt !== null ? now - endedAt > CHECK_SHOWN_AFTER : !alive(Number(p.pid))) return null
  const names = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  return { pid: Number(p.pid), startedAt: Number(p.startedAt) || now, endedAt, total: p.total, done: p.done, failed: names(p.failed), running: names(p.running), note: String(p.note ?? '') }
}

/** The status bar's words for it, and what to say on hover. */
export function progressText(p: CheckProgress): { text: string; tip: string; state: 'running' | 'passed' | 'failed' } {
  const kind = p.note ? `${p.note} check` : 'Check'
  const failed = p.failed.length ? `Failed: ${p.failed.join(', ')}` : ''
  if (p.endedAt !== null) {
    return p.failed.length
      ? { text: `${kind} failed · ${p.failed.length} of ${p.total}`, tip: failed, state: 'failed' }
      : { text: `${kind} passed · ${p.total}`, tip: `All ${p.total} scenarios passed`, state: 'passed' }
  }
  const tip = [p.running.length ? `Running: ${p.running.join(', ')}` : '', failed].filter(Boolean).join('\n')
  return { text: `${kind} ${p.done}/${p.total}${p.failed.length ? ` · ${p.failed.length} failed` : ''}`, tip, state: p.failed.length ? 'failed' : 'running' }
}
