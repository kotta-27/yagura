// Reads a git patch into files, hunks and lines, and lays the lines out for reading.

export interface DiffLine {
  type: 'ctx' | 'add' | 'del'
  text: string
  /** Line numbers on the old and the new side (null on the side the line is not on). */
  old: number | null
  new: number | null
}

export interface Hunk {
  /** "@@ -12,7 +12,9 @@" and what git found above it (often the enclosing function). */
  range: string
  context: string
  lines: DiffLine[]
}

export interface FileDiff {
  path: string
  oldPath: string | null
  status: 'modified' | 'added' | 'deleted' | 'renamed'
  binary: boolean
  hunks: Hunk[]
  add: number
  del: number
}

const stripPrefix = (p: string) => p.replace(/\t$/, '').replace(/^[ab]\//, '')

/** "a/x b/x" → "x"; with a rename the two differ and the rename lines say which is which. */
function pathOfHeader(rest: string): string {
  const half = (rest.length - 1) / 2
  if (Number.isInteger(half) && rest.slice(2, half) === rest.slice(half + 3)) return rest.slice(2, half)
  return /^a\/(.+?) b\//.exec(rest)?.[1] ?? rest
}

export function parsePatch(text: string): FileDiff[] {
  const files: FileDiff[] = []
  let file: FileDiff | null = null
  let hunk: Hunk | null = null
  let oldNo = 0
  let newNo = 0

  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = { path: pathOfHeader(line.slice(11)), oldPath: null, status: 'modified', binary: false, hunks: [], add: 0, del: 0 }
      files.push(file)
      hunk = null
      continue
    }
    if (!file) continue
    if (!hunk) {
      // Between the file's first line and its first hunk.
      if (line.startsWith('new file mode')) file.status = 'added'
      else if (line.startsWith('deleted file mode')) file.status = 'deleted'
      else if (line.startsWith('rename from ')) {
        file.status = 'renamed'
        file.oldPath = line.slice(12)
      } else if (line.startsWith('rename to ')) file.path = line.slice(10)
      else if (line.startsWith('Binary files ') || line === 'GIT binary patch') file.binary = true
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null') file.path = stripPrefix(line.slice(4))
      else if (line.startsWith('--- ') && line !== '--- /dev/null' && file.status === 'deleted') file.path = stripPrefix(line.slice(4))
    }
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line)
    if (at) {
      oldNo = Number(at[1])
      newNo = Number(at[2])
      hunk = { range: line.slice(0, line.indexOf(' @@', 3) + 3), context: at[3], lines: [] }
      file.hunks.push(hunk)
      continue
    }
    if (!hunk) continue
    const mark = line[0]
    if (mark === '+') {
      hunk.lines.push({ type: 'add', text: line.slice(1), old: null, new: newNo++ })
      file.add++
    } else if (mark === '-') {
      hunk.lines.push({ type: 'del', text: line.slice(1), old: oldNo++, new: null })
      file.del++
    } else if (mark === ' ') {
      hunk.lines.push({ type: 'ctx', text: line.slice(1), old: oldNo++, new: newNo++ })
    }
    // "\ No newline at end of file" and the blank after the last line are not lines of the file.
  }
  return files
}

/** One row of a hunk: side by side it has an old and a new half; stacked, one of them. */
export interface Row {
  left: DiffLine | null
  right: DiffLine | null
  /** For a changed pair: where the two lines start and stop differing. */
  mark?: { from: number; leftTo: number; rightTo: number }
}

/** How a removed line and its replacement differ, when enough of them is shared to be worth showing. */
function changedSpan(a: string, b: string): Row['mark'] {
  const max = Math.min(a.length, b.length)
  let from = 0
  while (from < max && a[from] === b[from]) from++
  let tail = 0
  while (tail < max - from && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const shared = from + tail
  if (shared < 4 || shared < Math.max(a.length, b.length) * 0.3) return undefined
  return { from, leftTo: a.length - tail, rightTo: b.length - tail }
}

/** Pairs each run of removed lines with the added lines that follow it. */
export function rowsOf(hunk: Hunk): Row[] {
  const rows: Row[] = []
  const lines = hunk.lines
  let i = 0
  while (i < lines.length) {
    if (lines[i].type === 'ctx') {
      rows.push({ left: lines[i], right: lines[i] })
      i++
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++])
    while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++])
    for (let n = 0; n < Math.max(dels.length, adds.length); n++) {
      const left = dels[n] ?? null
      const right = adds[n] ?? null
      rows.push({ left, right, mark: left && right ? changedSpan(left.text, right.text) : undefined })
    }
  }
  return rows
}

/** A line cut where it starts and stops differing from its counterpart. */
export function pieces(text: string, from: number, to: number): [string, string, string] {
  return [text.slice(0, from), text.slice(from, to), text.slice(to)]
}

/** Where a hunk's old side starts and ends, from "@@ -21,9 +27,10 @@" (a hunk with no old lines ends before it starts). */
function oldSpan(range: string): { first: number; last: number } {
  const m = /^@@ -(\d+)(?:,(\d+))?/.exec(range)
  if (!m) return { first: 1, last: 0 }
  const start = Number(m[1])
  const count = m[2] === undefined ? 1 : Number(m[2])
  // With no old lines git gives the line the new ones go after.
  return count === 0 ? { first: start + 1, last: start } : { first: start, last: start + count - 1 }
}

/** How many unchanged lines the diff leaves out above a hunk: from the top of the file, or since the hunk before. */
export function hiddenBefore(hunks: Hunk[], i: number): number {
  const prevLast = i === 0 ? 0 : oldSpan(hunks[i - 1].range).last
  return Math.max(0, oldSpan(hunks[i].range).first - prevLast - 1)
}

/** How far a line is indented, in columns (a tab reaching the next multiple of 4): where its wrapped rest hangs from. */
export function leadOf(text: string): number {
  let col = 0
  for (const ch of text) {
    if (ch === ' ') col++
    else if (ch === '\t') col += 4 - (col % 4)
    else break
  }
  return col
}
