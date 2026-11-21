// The colour themes. Each one fills the page's colour variables (style.css uses only these),
// paints the terminal, and gives the window its colour before the page is drawn.
// Read by both the page and the main process; nothing here touches the DOM.

import data from './themes.json' with { type: 'json' }

export interface Palette {
  /** The deepest ground: the window, the tab and status bars, fields. */
  ink: string
  /** A pane's ground. */
  ground: string
  /** Cards, menus, dialogs. */
  raised: string
  /** Buttons, key caps, what the pointer is over. */
  lift: string
  line: string
  lineStrong: string
  text: string
  bright: string
  dim: string
  faint: string
  /** The one colour that marks what is chosen, focused or alive. */
  accent: string
  accentDeep: string
  /** Text on a field of accent. */
  onAccent: string
  /** The light that sweeps over working text. */
  glow: string
  /** Only for what waits on you. */
  warn: string
  green: string
  blue: string
  red: string
  code: string
  addBg: string
  delBg: string
  /** Terminal-only hues. */
  magenta: string
  cyan: string
}

export interface Theme {
  id: string
  name: string
  light?: boolean
  colors: Palette
}

/** The themes themselves, in themes.json: the terminal version (tui/) reads the same file. */
export const THEMES = data as Theme[]

export const DEFAULT_THEME = 'night'

export const themeById = (id: unknown): Theme => THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME)!

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

/** a toward b by t (0..1), as #rrggbb. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [rgb(a), rgb(b)]
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
}

/** The page's colour variables, by name (--line-strong and so on). */
export function cssVars(theme: Theme): Record<string, string> {
  const c = theme.colors
  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(c)) vars['--' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())] = v
  vars['--accent-rgb'] = rgb(c.accent).join(', ')
  vars['--ink-rgb'] = rgb(c.ink).join(', ')
  vars['--accent-wash'] = `rgba(${vars['--accent-rgb']}, ${theme.light ? 0.12 : 0.08})`
  // Faint tints over the ground: light on a dark theme, dark on a light one.
  vars['--wash-rgb'] = theme.light ? '0, 0, 0' : '255, 255, 255'
  Object.assign(vars, syntaxVars(theme))
  return vars
}

/**
 * The colours of code (Changes), as the variables Shiki's CSS-variables theme reads: the theme's own
 * hues, so code matches the terminal and the rest of the window. Strings lean toward the text a
 * little, so they stay readable on the green of an added line.
 */
export function syntaxVars(theme: Theme): Record<string, string> {
  const c = theme.colors
  return {
    '--shiki-foreground': c.text,
    '--shiki-background': 'transparent',
    '--shiki-token-keyword': c.magenta,
    '--shiki-token-function': c.blue,
    '--shiki-token-string': mix(c.green, c.text, 0.25),
    '--shiki-token-string-expression': mix(c.green, c.text, 0.25),
    '--shiki-token-constant': c.cyan,
    '--shiki-token-parameter': mix(c.warn, c.text, 0.35),
    '--shiki-token-comment': c.faint,
    '--shiki-token-punctuation': c.dim,
    '--shiki-token-link': c.blue,
    '--shiki-token-inserted': c.green,
    '--shiki-token-deleted': c.red,
    '--shiki-token-changed': c.warn,
  }
}

/** The terminal's colours (xterm's ITheme). */
export function termTheme(theme: Theme) {
  const c = theme.colors
  const toward = theme.light ? '#000000' : '#ffffff'
  const hues = { red: c.red, green: c.green, yellow: c.warn, blue: c.blue, magenta: c.magenta, cyan: c.cyan }
  const lift = (v: string) => mix(v, toward, 0.3)
  const bright = {
    brightRed: lift(hues.red),
    brightGreen: lift(hues.green),
    brightYellow: lift(hues.yellow),
    brightBlue: lift(hues.blue),
    brightMagenta: lift(hues.magenta),
    brightCyan: lift(hues.cyan),
  }
  return {
    background: c.ground,
    foreground: c.text,
    cursor: c.accent,
    cursorAccent: c.ground,
    selectionBackground: `rgba(${rgb(c.accent).join(', ')}, 0.28)`,
    ...hues,
    ...bright,
    black: theme.light ? c.bright : c.lift,
    brightBlack: theme.light ? c.dim : c.faint,
    white: theme.light ? c.lineStrong : c.text,
    brightWhite: theme.light ? c.lift : c.bright,
  }
}
