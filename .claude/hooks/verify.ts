// Before an agent ends its turn, it has checked what it changed: the tests, the type check and the
// check scenarios each part of the repository asks for (CLAUDE.md "変更を確かめる"), and said so when
// yagura has to be restarted for the change to show.
//
// Run by Claude Code (.claude/settings.json) with the hook's input on stdin:
//   PostToolUse  Edit / Write / MultiEdit / NotebookEdit: notes which file changed, and when
//                Bash: notes a check that was run (npm test, npm run check, tsc), and when
//   Stop         if something changed after the check it needs, holds the agent back once and says what is left
//
// What it notes lives in the temp folder, one file per session. Files changed through the shell
// (sed, a script) are not seen. Tested by app/tests/verify-hook.test.ts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'

export type Kind = 'test' | 'typecheck' | 'check' | 'bridge-tsc'
type Check = { kind: Kind; files: RegExp; command: string }

/** What has been noted in a session: when each file was changed and each check run (ms), and when the agent was held back or the user told to restart. */
export type State = { edits?: Record<string, number>; runs?: Partial<Record<Kind, number>>; heldAt?: number; toldAt?: number }

/** What Claude Code hands a hook, as far as this one reads it. */
export type HookInput = {
  hook_event_name?: string
  session_id?: string
  cwd?: string
  tool_name?: string
  tool_input?: { command?: string; file_path?: string; notebook_path?: string }
  stop_hook_active?: boolean
  transcript_path?: string
  last_assistant_message?: string
}

/** What each part of the repository needs run after it changes. `files` takes a path from the repository's root. */
export const CHECKS: Check[] = [
  { kind: 'test', files: /^app\/(src|tests)\/.*\.ts$/, command: 'cd app && npm test' },
  { kind: 'typecheck', files: /^app\/src\/.*\.ts$/, command: 'cd app && npm run typecheck' },
  { kind: 'check', files: /^app\/src\/renderer\/|^app\/scripts\/scenarios\//, command: 'cd app && npm run check -- --for=<変えたファイル,…>' },
  { kind: 'bridge-tsc', files: /^bridge\/src\//, command: 'cd bridge && npx tsc' },
]

/** Changes the running yagura picks up only after a restart (renderer changes show at once in development). */
export const NEEDS_RESTART = /^app\/src\/(main|preload)\/|^bridge\/src\//

/** Which checks a shell command ran: each of its steps (split at ; && || and lines) in the folder it runs in, following cd. */
export function checkRun(command: string, cwd = ''): Kind[] {
  const kinds = new Set<Kind>()
  let dir = cwd
  for (const raw of command.split(/&&|\|\||;|\n/)) {
    const step = raw.replace(/[()]/g, ' ').trim()
    const cd = /^cd\s+(\S+)/.exec(step)
    if (cd) {
      dir = cd[1].startsWith('/') ? cd[1] : `${dir}/${cd[1]}`
      continue
    }
    const inBridge = /\bbridge\b/.test(step) || /\/bridge\/?$/.test(dir)
    const inApp = /\bapp\b/.test(step) || /\/app\/?$/.test(dir)
    if (/\bnpm (run )?test\b|node [^|]*--test\b/.test(step) && !inBridge) kinds.add('test')
    if (/\bnpm run typecheck\b/.test(step) || (/\btsc\b/.test(step) && inApp && !inBridge)) kinds.add('typecheck')
    if (/\bnpm run check\b|scripts\/check\.mjs/.test(step)) kinds.add('check')
    if (/\btsc\b/.test(step) && inBridge) kinds.add('bridge-tsc')
  }
  return [...kinds]
}

/** A path as the rules read it: from the repository's root, or null when outside it. */
export function fromRoot(root: string, path: string | undefined): string | null {
  if (!path) return null
  const rel = relative(root, isAbsolute(path) ? path : join(root, path))
  return rel.startsWith('..') || isAbsolute(rel) ? null : rel.split('\\').join('/')
}

/** Notes what a tool did into the session's state. */
export function note(state: State, input: HookInput, root: string, now = Date.now()): State {
  if (input.tool_name === 'Bash') {
    const runs = { ...state.runs }
    for (const k of checkRun(String(input.tool_input?.command ?? ''), String(input.cwd ?? ''))) runs[k] = now
    return { ...state, runs }
  }
  const rel = fromRoot(root, input.tool_input?.file_path ?? input.tool_input?.notebook_path)
  return rel ? { ...state, edits: { ...state.edits, [rel]: now } } : state
}

/** The checks left to run, each with the files changed since it last ran (or since the agent was last held back). */
export function pending(state: State): (Check & { changed: string[] })[] {
  const left: (Check & { changed: string[] })[] = []
  for (const c of CHECKS) {
    const since = Math.max(state.runs?.[c.kind] ?? 0, state.heldAt ?? 0)
    const changed = Object.entries(state.edits ?? {})
      .filter(([f, t]) => c.files.test(f) && t > since)
      .map(([f]) => f)
    if (changed.length) left.push({ ...c, changed })
  }
  return left
}

/** Files that need a restart to show, changed since the user was last told so (or the agent last held back). */
export function restartFiles(state: State): string[] {
  const since = Math.max(state.heldAt ?? 0, state.toldAt ?? 0)
  return Object.entries(state.edits ?? {})
    .filter(([f, t]) => NEEDS_RESTART.test(f) && t > since)
    .map(([f]) => f)
}

/** Whether a reply tells the user about restarting. */
export const mentionsRestart = (text: string) => /再起動|restart/i.test(text)

const some = (files: string[], n: number) => files.slice(0, n).join(', ') + (files.length > n ? ' ほか' : '')

/** What Stop says: null to let the agent end, or why it is held back. */
export function stopReason(state: State, reply: string): string | null {
  const left = pending(state)
  const restart = restartFiles(state)
  const lines: string[] = []
  if (left.length) {
    lines.push('変更したあとに、まだ流していない確認があります。')
    for (const c of left) lines.push(`- \`${c.command}\`（${some(c.changed, 4)} を変えたため）`)
    lines.push('確認は verifier サブエージェントに回せます（Agent ツールで subagent_type: "verifier"。変えたファイルと、変更の狙いを伝える）。落ちたものと見た目のおかしい点だけが返ってくるので、その間に次の作業へ進めます。')
    if (left.some((c) => c.kind === 'check')) lines.push('自分で流すなら、check で出たスクリーンショットは Read で開いて目で見てください。')
  }
  if (restart.length && !mentionsRestart(reply)) {
    lines.push(`${some(restart, 3)} を変えたので、動いている yagura に反映するには再起動が要ります。利用者にそう伝えてください（自分では再起動しない）。`)
  }
  if (!lines.length) return null
  lines.push('流す必要がない変更なら（コメントだけ、まだ途中で利用者に質問している、など）、その理由を一言書いて終えてかまいません。')
  return lines.join('\n')
}

/** The text of the agent's reply in this turn, from the transcript's lines: what came after the user's last message. */
export function lastReply(lines: string[]): string {
  const texts: string[] = []
  for (let i = lines.length - 1; i >= 0; i--) {
    let e
    try {
      e = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (e.isSidechain) continue
    const content = e.message?.content
    if (e.type === 'user') {
      const typed = typeof content === 'string' || (Array.isArray(content) && content.some((b: { type: string }) => b.type === 'text'))
      if (typed && !e.isMeta) break
      continue
    }
    if (e.type === 'assistant' && Array.isArray(content)) {
      texts.unshift(...content.filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text))
    }
  }
  return texts.join('\n')
}

const DIR = join(tmpdir(), 'yagura-verify-hook')
const stateFile = (session: string) => join(DIR, `${session.replace(/[^\w-]/g, '')}.json`)

function load(session: string): State {
  try {
    return JSON.parse(readFileSync(stateFile(session), 'utf8'))
  } catch {
    return {}
  }
}

function save(session: string, state: State) {
  mkdirSync(DIR, { recursive: true })
  writeFileSync(stateFile(session), JSON.stringify(state))
}

function main() {
  const input: HookInput = JSON.parse(readFileSync(0, 'utf8') || '{}')
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
  const session = input.session_id ?? 'unknown'
  if (input.hook_event_name === 'PostToolUse') return save(session, note(load(session), input, root))
  if (input.hook_event_name !== 'Stop') return
  // Held back once already in this turn: the agent has answered it, so it may end.
  if (input.stop_hook_active) return
  const state = load(session)
  let reply = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : ''
  if (!reply && input.transcript_path) {
    try {
      reply = lastReply(readFileSync(input.transcript_path, 'utf8').split('\n').filter(Boolean))
    } catch {}
  }
  const reason = stopReason(state, reply)
  if (!reason) {
    // Told this time: later turns need not say it again for the same changes.
    if (restartFiles(state).length && mentionsRestart(reply)) save(session, { ...state, toldAt: Date.now() })
    return
  }
  save(session, { ...state, heldAt: Date.now() })
  process.stdout.write(JSON.stringify({ decision: 'block', reason }))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main()
  } catch (e) {
    // A broken hook must not stop the agent's work: say so and let it go on.
    process.stderr.write(`verify hook: ${e instanceof Error ? e.message : String(e)}\n`)
  }
}
