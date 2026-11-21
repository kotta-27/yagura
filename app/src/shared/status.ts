// What a repository's own tools say about a working folder, for yagura to show: where the work stands in
// that repository's gates (a check running, a self-review passed, a build failed) and whether it waits for
// the person. yagura does not know what a "self-review" or a "check" is; it reads what was written.
//
// The contract (README, "Status from a repository's tools"): a tool writes one JSON file per thing it
// reports to `<working folder>/.yagura/status/<id>.json`:
//
//   { "version": 1, "label": "Self-review", "state": "passed", "detail": "2 rounds",
//     "needs": "Confirm: is the retry limit right?", "progress": { "done": 12, "total": 49 },
//     "head": "<commit this is about>", "pid": 1234, "until": 1795000600000,
//     "open": "tmp/pr-work/x/review.md", "updatedAt": 1795000000000 }
//
// Only `version`, `label` and `state` are required. A file that cannot be read is not hidden: it is shown as
// unreadable, so whoever wrote it finds out.

export const STATUS_VERSION = 1

/** running: at work; waiting: needs the person; passed / failed: a gate's result; idle: nothing to say now. */
export type StatusState = 'running' | 'waiting' | 'passed' | 'failed' | 'idle'
const STATES: StatusState[] = ['running', 'waiting', 'passed', 'failed', 'idle']

export interface StatusItem {
  id: string
  label: string
  state: StatusState
  /** A few words more: "2 rounds", "3 of 12 specs". */
  detail: string
  /** What the person is asked to do or decide; with it, the item counts as waiting for them whatever its state. */
  needs: string
  progress: { done: number; total: number } | null
  /** A file (from the working folder) or URL that says more, to open in the pane beside the conversation. */
  open: string
  updatedAt: number | null
  /** It is about another commit than the folder is on now: a result that no longer holds. */
  stale: boolean
  /** The file could not be read as the contract asks: why. `label` is then the file's id. */
  error: string
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/**
 * One status file as an item to show; null when there is nothing to show: no state to speak of (idle with
 * nothing asked), a run whose process is gone without it having said how it ended, or one past its `until`.
 * `head` is the commit the folder is on (null: unknown, nothing is called stale).
 */
export function readStatus(id: string, raw: string, head: string | null, alive: (pid: number) => boolean, now = Date.now()): StatusItem | null {
  const broken = (error: string): StatusItem => ({ id, label: id, state: 'failed', detail: '', needs: '', progress: null, open: '', updatedAt: null, stale: false, error })
  let o: Record<string, unknown>
  try {
    o = JSON.parse(raw)
  } catch {
    return broken('Not JSON')
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return broken('Not a JSON object')
  if (o.version !== STATUS_VERSION) return broken(`Version ${JSON.stringify(o.version) ?? 'missing'}: this yagura reads version ${STATUS_VERSION}`)
  const label = text(o.label, 40)
  if (!label) return broken('No label')
  if (!STATES.includes(o.state as StatusState)) return broken(`Unknown state ${JSON.stringify(o.state) ?? '(none)'}: one of ${STATES.join(', ')}`)
  const state = o.state as StatusState
  const needs = text(o.needs, 400)
  if (state === 'idle' && !needs) return null
  if (typeof o.until === 'number' && now > o.until) return null
  if (state === 'running' && typeof o.pid === 'number' && !alive(o.pid)) return null
  const p = o.progress as { done?: unknown; total?: unknown } | undefined
  const progress = p && typeof p.done === 'number' && typeof p.total === 'number' && p.total > 0 ? { done: Math.max(0, Math.min(p.done, p.total)), total: p.total } : null
  const about = text(o.head, 64)
  return {
    id,
    label,
    state,
    detail: text(o.detail, 120),
    needs,
    progress,
    open: text(o.open, 1000),
    updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : null,
    stale: !!about && !!head && about !== head,
    error: '',
  }
}

/** Whether an item asks for the person: it says what it needs, or it is waiting. A stale result asks for nothing. */
export const needsPerson = (i: StatusItem) => !i.stale && !i.error && (i.state === 'waiting' || !!i.needs)

/** How it is drawn: by what it calls for, most pressing first. */
export type StatusLook = 'waiting' | 'failed' | 'running' | 'passed' | 'stale'
export const lookOf = (i: StatusItem): StatusLook => (i.error ? 'failed' : i.stale ? 'stale' : needsPerson(i) ? 'waiting' : i.state === 'idle' ? 'passed' : i.state)
const ORDER: StatusLook[] = ['waiting', 'failed', 'running', 'passed', 'stale']
export const byUrgency = (items: StatusItem[]) => [...items].sort((a, b) => ORDER.indexOf(lookOf(a)) - ORDER.indexOf(lookOf(b)) || a.label.localeCompare(b.label))

/** An item in a few words, and what to say on hover. */
export function statusText(i: StatusItem): { text: string; tip: string } {
  if (i.error) return { text: `${i.label}: unreadable`, tip: `.yagura/status/${i.id}.json: ${i.error}` }
  const words: Record<StatusState, string> = { running: i.progress ? `${i.progress.done}/${i.progress.total}` : 'running', waiting: 'needs you', passed: 'passed', failed: 'failed', idle: 'needs you' }
  // A result that also asks something says both; waiting and idle already say it.
  const said = i.stale ? 'out of date' : i.needs && i.state !== 'waiting' && i.state !== 'idle' ? `${words[i.state]} · needs you` : words[i.state]
  const tip = [i.needs, i.detail, i.stale ? 'About an earlier commit than the folder is on now' : '', i.open ? 'Click to open' : ''].filter(Boolean).join('\n')
  return { text: `${i.label} ${said}${i.detail && !i.stale ? ` · ${i.detail}` : ''}`, tip }
}
