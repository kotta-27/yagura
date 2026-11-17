// Starting other programs (git, gh, the user's shell…): the environment they get, and one way to
// run one and hear how it went. Always a program and its arguments, never a line for a shell to read.
import { execFile } from 'node:child_process'

/**
 * Variables that describe the program yagura was started from (Claude Code, Electron, tmux…), not the user's world.
 * Also the folder yagura was started for: left in a shell, `yagura-app` run there would open that folder, not the shell's.
 */
const FOREIGN = /^(CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|ELECTRON_|HERDR_|TMUX|TERM_PROGRAM|YAGURA_CWD$|INIT_CWD$)/

/**
 * The environment a child gets: `base` without what describes another host program, the login
 * shell's PATH, then `extra` (a variable set to undefined there is removed).
 */
export function childEnvOf(base: Record<string, string | undefined>, path: string, extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !FOREIGN.test(k)) env[k] = v
  env.PATH = path
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  return env
}

export interface RunOptions {
  env: Record<string, string>
  cwd?: string
  /** ms; none by default. */
  timeout?: number
  /** Bytes of output; Node's 1 MB by default. */
  maxBuffer?: number
  /** Exit codes that mean it went well (`git diff --no-index` says 1 for "they differ"); [0] by default. */
  okCodes?: number[]
}

/** How a run went: `code` is null when it never ran, was killed or timed out; `out` is what it printed, as printed. */
export type Ran = { ok: boolean; code: number | null; out: string }

export function run(cmd: string, args: string[], o: RunOptions): Promise<Ran> {
  return new Promise((done) => {
    execFile(cmd, args, { cwd: o.cwd, env: o.env, timeout: o.timeout, maxBuffer: o.maxBuffer ?? 1024 * 1024 }, (err, stdout) => {
      const raw = err ? (err as { code?: unknown }).code : 0
      const code = typeof raw === 'number' ? raw : null
      done({ ok: code !== null && (o.okCodes ?? [0]).includes(code), code, out: String(stdout ?? '') })
    })
  })
}
