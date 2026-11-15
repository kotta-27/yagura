// Where the bridge is and what runs it, which differs between running from the repository and
// running as the built yagura.app (npm run dist).

export type BridgeLaunch = { command: string; args: string[]; env: Record<string, string> }

export type Running = {
  /** app.isPackaged */
  packaged: boolean
  /** app.getAppPath(): the app folder from the repository, unused when packaged */
  appPath: string
  /** process.resourcesPath: yagura.app/Contents/Resources, where the bridge is copied */
  resourcesPath: string
  /** process.execPath: the yagura binary itself when packaged */
  execPath: string
  env: Record<string, string | undefined>
}

/**
 * From the repository the bridge is the one beside the app, run by the `node` on PATH.
 * Built, it is a copy inside the app, run by the app's own binary as Node (Electron's Node
 * strips the types from .ts as the system one does), so the app needs no Node installed.
 * YAGURA_BRIDGE and YAGURA_NODE override either.
 */
export function bridgeLaunch(r: Running): BridgeLaunch {
  const script = r.env.YAGURA_BRIDGE ?? (r.packaged ? `${r.resourcesPath}/bridge/src/main.ts` : `${r.appPath}/../bridge/src/main.ts`)
  if (r.env.YAGURA_NODE) return { command: r.env.YAGURA_NODE, args: [script], env: {} }
  if (r.packaged) return { command: r.execPath, args: [script], env: { ELECTRON_RUN_AS_NODE: '1' } }
  return { command: 'node', args: [script], env: {} }
}

/** Why the bridge stopped, in a line, from its last words on stderr. */
export function bridgeStopped(said: string[], code: number | null, signal: string | null): string {
  const missing = said.map((l) => l.match(/Cannot find (?:package|module) '([^']+)'/)).findLast(Boolean)
  if (missing) return `The bridge couldn't load ${missing[1]}. Run npm install in bridge/ and restart yagura`
  const reason = said.findLast((l) => /\b\w*Error\b|error:/i.test(l))?.trim()
  const how = signal ? `was stopped (${signal})` : `exited (code ${code})`
  return `The bridge ${how}${reason ? `: ${reason.slice(0, 300)}` : ''}. Restart yagura to start it again`
}
