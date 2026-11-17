// The fonts the window is drawn in, chosen in Settings from those installed on the Mac.
// Two choices: the interface's, and the one for code, diffs and terminals. Unset, each is
// yagura's own (style.css). Japanese a chosen font lacks falls back as it does by default.

export interface FontChoice {
  /** The interface's family; missing or empty: the default. */
  font_ui?: string
  /** The family for code, diffs and terminals; missing or empty: the default. */
  font_mono?: string
}

/** The terminal's stack when nothing is chosen (xterm can't read CSS variables). */
export const TERM_DEFAULT = "'JetBrains Mono Variable', 'Zen Kaku Gothic New', Menlo, monospace"

/** A family name as a CSS string, whatever it holds. */
export function quoteFamily(name: string): string {
  return `"${name.replace(/[\\"]/g, '\\$&').replace(/\n/g, ' ')}"`
}

/**
 * The stacks for --ui and --mono (null: leave style.css's default) and for terminals.
 * A chosen font goes first; what follows fills in what it lacks, Japanese above all.
 */
export function fontStacks(c: FontChoice): { ui: string | null; mono: string | null; term: string } {
  const ui = c.font_ui?.trim()
  const mono = c.font_mono?.trim()
  return {
    ui: ui ? `${quoteFamily(ui)}, 'Zen Kaku Gothic New', 'Hiragino Sans', sans-serif` : null,
    mono: mono ? `${quoteFamily(mono)}, ui-monospace, Menlo, monospace` : null,
    term: mono ? `${quoteFamily(mono)}, 'Zen Kaku Gothic New', Menlo, monospace` : TERM_DEFAULT,
  }
}

/** style.css's --ui and --mono, for showing the default beside the others (keep the two alike). */
export const UI_DEFAULT = "'JetBrains Mono Variable', 'Zen Kaku Gothic New', 'Hiragino Sans', sans-serif"
export const MONO_DEFAULT = "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, Menlo, monospace"

/** The stack text would be drawn in with `family` chosen for the interface or for code ('' : the default). */
export function stackFor(kind: 'ui' | 'mono', family: string): string {
  const s = fontStacks(kind === 'ui' ? { font_ui: family } : { font_mono: family })
  return (kind === 'ui' ? s.ui : s.mono) ?? (kind === 'ui' ? UI_DEFAULT : MONO_DEFAULT)
}

/** Families to offer: no hidden system ones (named with a leading dot), each once, in order. */
export function familiesOf(names: string[]): string[] {
  return [...new Set(names.map((n) => n.trim()).filter((n) => n && !n.startsWith('.')))].sort((a, b) => a.localeCompare(b))
}

const SYMBOLS = /dings|dingbats|symbol/i

let listed: Promise<{ all: string[]; mono: string[] }> | undefined

/**
 * The font families installed, and which of them are monospaced (narrow and wide letters measure
 * the same; one without Latin letters falls back to a serif, which fails that). Read once.
 */
export function installedFonts(): Promise<{ all: string[]; mono: string[] }> {
  listed ??= (async () => {
    const w = window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> }
    if (!w.queryLocalFonts) return { all: [], mono: [] }
    const all = familiesOf((await w.queryLocalFonts()).map((f) => f.family))
    const ctx = new OffscreenCanvas(1, 1).getContext('2d')!
    const width = (family: string, text: string) => {
      ctx.font = `16px ${quoteFamily(family)}, serif`
      return ctx.measureText(text).width
    }
    // Symbol fonts (Webdings and the like) have letters of one width too, but no letters to write code in.
    const mono = all.filter((f) => !SYMBOLS.test(f) && Math.abs(width(f, 'iiiiiiiiii') - width(f, 'MMMMMMMMMM')) < 0.5)
    return { all, mono }
  })().catch(() => {
    listed = undefined
    return { all: [], mono: [] }
  })
  return listed
}
