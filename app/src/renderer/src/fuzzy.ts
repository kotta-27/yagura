// Matching what was typed against names: the letters in order, not necessarily together.

/** How well `text` answers `query` (higher is better), or null when the letters are not all there in order. */
export function fuzzyScore(query: string, text: string): number | null {
  if (!query) return 0
  const q = query.toLowerCase()
  const t = text.toLowerCase()
  let from = 0
  let prev = -2
  let streak = 0
  let score = 0
  for (const ch of q) {
    const at = t.indexOf(ch, from)
    if (at < 0) return null
    streak = at === prev + 1 ? streak + 1 : 0
    // Letters that run together, or start a word or a path segment, are what people type.
    const starts = at === 0 || /[/\s._\-›:]/.test(t[at - 1])
    score += 1 + streak * 2 + (starts ? 3 : 0) - Math.min(3, (at - from) * 0.1)
    prev = at
    from = at + 1
  }
  // The whole query found as typed counts for more than scattered letters; shorter names win ties.
  if (t.includes(q)) score += 6
  return score - t.length * 0.01
}

/** The best matches first. `nameOf` is the part worth most (a file's name rather than its folders). */
export function ranked<T>(items: T[], query: string, textOf: (item: T) => string, limit: number, nameOf?: (item: T) => string): T[] {
  if (!query) return items.slice(0, limit)
  const scored: { item: T; score: number }[] = []
  for (const item of items) {
    const score = fuzzyScore(query, textOf(item))
    if (score === null) continue
    const name = nameOf ? fuzzyScore(query, nameOf(item)) : null
    scored.push({ item, score: score + (name ?? -4) * 0.8 })
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.item)
}
