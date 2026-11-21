// Reads what repositories' tools wrote about the working folders in use (shared/status.ts has the contract):
// `<folder>/.yagura/status/*.json`, looked for from each pane's folder upwards, once a second.
import { execFile } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readStatus } from '../shared/status.ts'
import type { StatusItem } from '../shared/status.ts'

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The folder whose status a working folder shows: itself or the nearest one above it that has `.yagura/status`. */
export function statusRoot(cwd: string, has: (dir: string) => boolean = hasStatus): string | null {
  const stop = dirname(homedir())
  for (let dir = cwd, i = 0; dir && dir !== '/' && dir !== stop && i < 12; dir = dirname(dir), i++) if (has(dir)) return dir
  return null
}
function hasStatus(dir: string) {
  try {
    readdirSync(join(dir, '.yagura', 'status'))
    return true
  } catch {
    return false
  }
}

/** The commit each folder is on, asked of git now and then (only for folders with a result about a commit). */
const heads = new Map<string, { head: string | null; at: number }>()
function headOf(root: string, now: number): string | null {
  const known = heads.get(root)
  if (!known || now - known.at > 3000) {
    heads.set(root, { head: known?.head ?? null, at: now })
    execFile('git', ['-C', root, 'rev-parse', 'HEAD'], { timeout: 2000 }, (err, out) => heads.set(root, { head: err ? null : out.trim(), at: Date.now() }))
  }
  return heads.get(root)!.head
}

/** What a folder's status files say now, in the files' order. */
export function folderStatus(root: string, now = Date.now()): StatusItem[] {
  let files: string[] = []
  try {
    files = readdirSync(join(root, '.yagura', 'status')).filter((f) => f.endsWith('.json')).sort()
  } catch {
    return []
  }
  const items: StatusItem[] = []
  for (const f of files) {
    let raw: string
    try {
      raw = readFileSync(join(root, '.yagura', 'status', f), 'utf8')
    } catch {
      continue
    }
    // An empty file is one being written: the next look gets it whole.
    if (!raw.trim()) continue
    const about = /"head"\s*:/.test(raw) ? headOf(root, now) : null
    const item = readStatus(f.slice(0, -5), raw, about, alive, now)
    if (item) items.push(item)
  }
  return items
}

/**
 * Watches the folders the window names; `tell` gets, whenever it changes, each watched folder's items
 * (a folder with no status takes no part and is left out) and where its status is kept.
 */
export function watchStatus(tell: (all: Record<string, { root: string; items: StatusItem[] }>) => void) {
  let cwds: string[] = []
  let said = '{}'
  const look = () => {
    const all: Record<string, { root: string; items: StatusItem[] }> = {}
    const now = Date.now()
    for (const cwd of cwds) {
      const root = statusRoot(cwd)
      if (root) all[cwd] = { root, items: folderStatus(root, now) }
    }
    const next = JSON.stringify(all)
    if (next === said) return
    said = next
    tell(all)
  }
  setInterval(look, 1000).unref()
  return {
    /** The folders of the panes now open. */
    watch(list: string[]) {
      cwds = [...new Set(list.filter((c) => typeof c === 'string' && c.startsWith('/')))].slice(0, 200)
      look()
    },
    now: () => JSON.parse(said) as Record<string, { root: string; items: StatusItem[] }>,
  }
}
