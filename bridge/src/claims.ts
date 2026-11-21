// Who edited which file lately, across the agents this bridge runs: so an agent about to edit a
// file another one has just edited is held back once and told, instead of overwriting its work
// (two agents in one folder do not see each other's conversations). The agent then reads the file
// again, and talks to the other one or to the user; its next try at the same file goes through.

/** Edits older than this are no longer another agent's work in progress. */
export const CLAIM_WINDOW = 10 * 60_000

export type Clash = { by: string; at: number }

export class Claims {
  /** file → agent → when it last edited it (ms). */
  private edits = new Map<string, Map<string, number>>()
  /** "agent file other" an agent has been told about: it is not held back for the same again. */
  private told = new Set<string>()

  /** An agent is editing a file. */
  note(id: string, path: string, now: number) {
    let by = this.edits.get(path)
    if (!by) this.edits.set(path, (by = new Map()))
    by.set(id, now)
  }

  /**
   * Whether an agent about to edit a file should stop first: the other agent that edited it most
   * lately, within the window, when this agent has not been told of it yet. Asking counts as telling.
   */
  check(id: string, path: string, now: number): Clash | null {
    let latest: Clash | null = null
    for (const [by, at] of this.edits.get(path) ?? []) {
      if (by !== id && now - at <= CLAIM_WINDOW && (!latest || at > latest.at)) latest = { by, at }
    }
    if (!latest) return null
    const key = `${id}\n${path}\n${latest.by}`
    if (this.told.has(key)) return null
    this.told.add(key)
    return latest
  }

  /** An agent has ended: its edits stay (the files are still changed), what it was told goes. */
  forget(id: string) {
    for (const key of this.told) if (key.startsWith(`${id}\n`)) this.told.delete(key)
  }
}

/** What the held-back agent is told. `who` describes the other agent (what it was asked), `mins` how long ago it edited. */
export function clashReason(path: string, who: string, ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000))
  return (
    `Another agent in yagura (${who}) edited ${path} ${mins} minute${mins === 1 ? '' : 's'} ago, and may still be working on it. ` +
    `This edit was held back so that you do not overwrite its work. Read the file again to see what it changed. ` +
    `If your change is in another part of the file, make the edit again: it will go through. ` +
    `If it touches the same part, do not guess: ask that agent (ListAgents, then SendMessage) or tell the user which file both of you need, and wait for an answer.`
  )
}
