// Which check scenarios a change calls for. A scenario drives the app from outside and imports none of its
// source, so what it depends on cannot be read off the code: it is recorded instead. `npm run check:map` runs
// every scenario with the page's JS coverage on and notes, for each, the source files whose functions ran
// (scripts/scenario-map.json). `npm run check -- --for=<files>` (or `--changed`) then runs only the
// scenarios that ran a changed file; a change the map cannot place runs them all.
import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Changes that reach every scenario, or that the page's coverage does not see (the main process, the bridge, styles). */
const EVERYTHING = [/^app\/src\/(main|preload|shared)\//, /^bridge\/src\//, /^app\/scripts\/check\.mjs$/, /^app\/(package(-lock)?\.json|electron\.vite\.config\.\w+)$/, /^app\/src\/renderer\/index\.html$/]
/** The page's own source: a file here that the map does not know is new, or one coverage cannot place (CSS). */
const PAGE = /^app\/src\/renderer\//

/**
 * The scenarios to run for these changed files (paths from the repository's root).
 * `map`: { sources: every source file in the page's bundle, files: { scenario: the source files it ran } }.
 * Returns the names, whether that is all of them and why, and a line per reason.
 */
export function pick(map, changed, all) {
  const names = new Set()
  const why = []
  const everything = (reason) => ({ names: [...all], all: true, why: [reason] })
  if (!map) return everything('There is no scenario map yet (npm run check:map)')
  for (const p of changed) {
    const own = /^app\/scripts\/scenarios\/([^/]+)\.mjs$/.exec(p)?.[1]
    if (own) {
      if (all.includes(own)) names.add(own)
      continue
    }
    if (EVERYTHING.some((r) => r.test(p))) return everything(`${p} reaches every scenario`)
    if (!PAGE.test(p)) continue
    if (!map.sources.includes(p)) return everything(`${p} is not in the scenario map (a new file, or styles): npm run check:map after adding scenarios for it`)
    const ran = all.filter((n) => map.files[n]?.includes(p))
    if (ran.length === all.length) return everything(`${p} runs in every scenario`)
    for (const n of ran) names.add(n)
    why.push(ran.length ? `${p}: ${ran.join(', ')}` : `${p}: no scenario runs it`)
  }
  // A scenario the map has never run could run anything: it goes along, until the map is made again.
  const unmapped = all.filter((n) => !map.files[n])
  if (names.size && unmapped.length) why.push(`not in the map yet (npm run check:map): ${unmapped.join(', ')}`)
  if (names.size) for (const n of unmapped) names.add(n)
  return { names: all.filter((n) => names.has(n)), all: false, why }
}

/** Reads the scripts the page ran: their text, and where each place in them came from. */
export function scriptReader(root) {
  const known = new Map()
  return (url) => {
    if (known.has(url)) return known.get(url)
    let script = null
    try {
      const file = fileURLToPath(url)
      const text = readFileSync(file, 'utf8')
      const ref = /\/\/# sourceMappingURL=(\S+)\s*$/.exec(text)?.[1]
      const map = new SourceMap(JSON.parse(readFileSync(resolve(dirname(file), ref ?? `${file}.map`), 'utf8')))
      const starts = [0]
      for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
      /** The source file (from the repository's root) a place in the script came from; null for a library's or none. */
      const sourceAt = (offset) => {
        let lo = 0, hi = starts.length - 1
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1
          if (starts[mid] <= offset) lo = mid
          else hi = mid - 1
        }
        const from = map.findEntry(lo, offset - starts[lo]).originalSource
        if (!from) return null
        const path = relative(root, from.startsWith('file:') ? fileURLToPath(from) : resolve(dirname(file), from)).split('\\').join('/')
        return path.startsWith('..') || path.includes('node_modules/') ? null : path
      }
      const sources = map.payload.sources
        .map((s) => relative(root, s.startsWith('file:') ? fileURLToPath(s) : resolve(dirname(file), s)).split('\\').join('/'))
        .filter((s) => !s.startsWith('..') && !s.includes('node_modules/'))
      script = { sourceAt, sources }
    } catch {
      // Not a file of ours, or built without a source map: nothing to say about it.
    }
    known.set(url, script)
    return script
  }
}

/**
 * The source files whose functions ran, from V8's coverage of a page (Profiler.takePreciseCoverage).
 * A script's first entry is the script as a whole, which every load runs: it says nothing and is left out.
 */
export function sourcesRun(coverage, read) {
  const ran = new Set()
  for (const script of coverage) {
    const from = read(script.url)
    if (!from) continue
    for (const fn of script.functions) {
      const r = fn.ranges[0]
      if (!r || !r.count || r.startOffset === 0) continue
      const source = from.sourceAt(r.startOffset)
      if (source) ran.add(source)
    }
  }
  return [...ran].sort()
}
