// An agent working a long while without a word to the user: the user watches "Thinking…" with no idea
// where the work is going, and no chance to stop a choice before it is built on. After some time and some
// tool calls without a reply, the next tool result carries a reminder to say, in a line or two, what has
// been found and what comes next. Then the clock starts again, so it asks once per stretch of silence.

/** Seconds without a word after which the agent is reminded (0: never). */
export const QUIET_SECONDS = Number(process.env.YAGURA_NUDGE_SECONDS ?? 40)
/** Tool calls without a word before it is reminded: a single slow command is not silence worth breaking. */
export const QUIET_TOOLS = 3

export function reminder(seconds: number, tools: number): string {
  return (
    `(From yagura, not the user.) The user has had no message from you for ${seconds}s while you worked (${tools} tool calls). ` +
    "Before your next tool call, write them one or two short lines: what you have found or done so far and what you will do next — " +
    "or a choice you are making, so they can stop you if they want otherwise. Then carry on."
  )
}

/** One session's silence: what it has said, and the tools it has run since. */
export class Quiet {
  private since: number
  private tools = 0
  private readonly seconds: number
  private readonly minTools: number

  constructor(now: number, seconds = QUIET_SECONDS, minTools = QUIET_TOOLS) {
    this.since = now
    this.seconds = seconds
    this.minTools = minTools
  }

  /** The agent wrote to the user (or the user wrote, starting a turn): the clock starts again. */
  said(now: number) {
    this.since = now
    this.tools = 0
  }

  /** A tool of the agent's own (not a subagent's) finished; the reminder to add to its result, if one is due. */
  tool(now: number): string | null {
    this.tools++
    if (this.seconds <= 0) return null
    const quiet = (now - this.since) / 1000
    if (quiet < this.seconds || this.tools < this.minTools) return null
    const text = reminder(Math.round(quiet), this.tools)
    this.said(now)
    return text
  }
}
