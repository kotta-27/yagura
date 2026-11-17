// The usage limits as the sidebar and the agent panes word them: what /usage reports (read every
// minute) and what Claude says of a limit as it nears. Every function is given the time, so the
// views share one clock (state.now) and the tests their own.
import { fmtElapsed } from './agent.ts'

/** A line of /usage: "Current session", 34%, "Nov 17 at 8pm (Asia/Tokyo)". */
export interface UsageItem {
  label: string
  pct: number
  resets: string | null
}

/** The latest word from Claude on a usage limit: close to it, or over it, and when it resets. */
export interface RateLimit {
  status: 'allowed' | 'allowed_warning' | 'rejected'
  /** five_hour, seven_day, seven_day_opus, ... */
  kind: string | null
  /** When the window resets (ms), if known. */
  resetsAt: number | null
}

/** A /usage line's name, short: "5-hour", "Weekly", "Weekly Fable". */
export function usageName(u: UsageItem): string {
  if (u.label === 'Current session') return '5-hour'
  if (u.label === 'Current week (all models)') return 'Weekly'
  const m = u.label.match(/^Current week \((.+)\)$/)
  return m ? `Weekly ${m[1]}` : u.label
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * When a window resets, from "Nov 15 at 4:30am (Asia/Tokyo)" or "4:30am (…)" (today), read as
 * local time (/usage words it in the Mac's zone, which the app runs in: see main/login.ts).
 */
export function resetDate(u: UsageItem, now: number): Date | null {
  if (!u.resets) return null
  const s = u.resets.split(' (')[0].trim()
  const m = /^(?:([A-Z][a-z]{2}) (\d{1,2})(?:,? (\d{4}))? at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(s)
  if (!m) return null
  let hour = Number(m[4]) % 12
  if (m[6].toLowerCase() === 'pm') hour += 12
  const d = new Date(now)
  if (m[1]) d.setMonth(MONTHS.indexOf(m[1]), Number(m[2]))
  if (m[3]) d.setFullYear(Number(m[3]))
  d.setHours(hour, Number(m[5] ?? 0), 0, 0)
  // A date without a year that has passed long ago is next year's (Dec → Jan).
  if (!m[3] && d.getTime() < now - 86_400_000 * 30) d.setFullYear(d.getFullYear() + 1)
  return d
}

/** When it resets, as /usage says it: "4:30am" today, else "Nov 20 2pm". */
export function resetLabel(u: UsageItem, now: number): string {
  if (!u.resets) return ''
  const s = u.resets.split(' (')[0]
  const [day, time] = s.split(' at ')
  if (!time) return s
  const today = new Date(now).toLocaleString('en-US', { month: 'short', day: 'numeric' })
  return day === today ? time : `${day} ${time}`
}

/** The time until a window resets: "1h 12m" (long) or "1:12" (short); '' when unknown or past. */
export function timeLeft(u: UsageItem, now: number, short = false): string {
  const d = resetDate(u, now)
  if (!d) return ''
  const mins = Math.ceil((d.getTime() - now) / 60_000)
  if (mins <= 0) return ''
  const h = Math.floor(mins / 60)
  const mm = mins % 60
  if (short) return `${h}:${String(mm).padStart(2, '0')}`
  return h ? `${h}h${mm ? ` ${mm}m` : ''}` : `${mm}m`
}

/** How full a window is, for its colour: yellow from 60%, red from 85%. */
export const level = (pct: number) => (pct >= 85 ? 'high' : pct >= 60 ? 'mid' : 'low')

/** How old the figures are: they are read once a minute, and the server moves them in steps. */
export function updatedText(at: number | null, now: number): string {
  if (!at) return ''
  const secs = Math.max(0, Math.round((now - at) / 1000))
  return secs < 10 ? 'Updated just now' : `Updated ${fmtElapsed(secs)} ago`
}

const LIMIT_NAMES: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'weekly Opus limit',
  seven_day_sonnet: 'weekly Sonnet limit',
  overage: 'extra usage limit',
}

/** What a rate_limit event says, its reset time in ms (it may come in seconds). */
export function rateLimitOf(ev: { status?: RateLimit['status']; kind?: string | null; resetsAt?: unknown }): RateLimit {
  const at = Number(ev.resetsAt) || null
  return { status: ev.status ?? 'allowed', kind: ev.kind ?? null, resetsAt: at && at < 1e12 ? at * 1000 : at }
}

/** A usage limit in a line: "Close to the 5-hour limit · resets 6:30 PM". */
export function limitText(r: RateLimit, now: number): string {
  const name = LIMIT_NAMES[r.kind ?? ''] ?? 'usage limit'
  const head = r.status === 'rejected' ? `${name[0].toUpperCase()}${name.slice(1)} reached` : `Close to the ${name}`
  if (!r.resetsAt) return head
  const d = new Date(r.resetsAt)
  const sameDay = d.toDateString() === new Date(now).toDateString()
  const when = d.toLocaleString('en-US', sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' })
  return `${head} · resets ${when}`
}
