// What the app takes from the user's login shell rather than from whatever started it: the PATH
// (Finder gives a bare one) and, when an agent started it, the time zone.

/** Run with `$SHELL -ilc`: the PATH, and TZ marked `=` when the profile sets it (empty or not). */
export const LOGIN_PROBE = 'printf "__PATH__%s\\n__TZ__%s%s\\n" "$PATH" "${TZ+=}" "$TZ"'

/** What the probe printed (after whatever the profile itself prints): PATH, and TZ (null: not set). Undefined: not found. */
export function parseLogin(out: string): { path?: string; tz?: string | null } {
  const path = /__PATH__(.*)\n/.exec(out.slice(out.lastIndexOf('__PATH__')))?.[1]
  const tz = /__TZ__(=?)(.*)\n?$/.exec(out.slice(out.lastIndexOf('__TZ__')))
  return { path: path?.trim(), tz: tz ? (tz[1] ? tz[2] : null) : undefined }
}

/**
 * The time zone the app should run in, if it should change. Started from Claude Code's shell
 * (CLAUDECODE is set: an agent ran `yagura-app`), the environment is that tool's, and its sandbox
 * sets TZ=UTC; the app would then show every time in UTC. There it takes the login shell's TZ
 * (none: the Mac's own zone). Started from a terminal, a TZ given is the user's and stays.
 * Returns `undefined` for no change, `null` to remove TZ, or the zone to set.
 */
export function timeZoneFor(env: Record<string, string | undefined>, loginTz: string | null | undefined): string | null | undefined {
  if (!env.CLAUDECODE || loginTz === undefined) return undefined
  return loginTz === (env.TZ ?? null) ? undefined : loginTz
}
