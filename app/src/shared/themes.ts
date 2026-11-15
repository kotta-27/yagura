// The colour themes. Each one fills the page's colour variables (style.css uses only these),
// paints the terminal, and gives the window its colour before the page is drawn.
// Read by both the page and the main process; nothing here touches the DOM.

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

export const THEMES: Theme[] = [
  {
    id: 'night',
    name: 'Night',
    colors: {
      ink: '#000000',
      ground: '#0a0a0a',
      raised: '#121212',
      lift: '#1a1a1a',
      line: '#222222',
      lineStrong: '#333333',
      text: '#e8e8e8',
      bright: '#ffffff',
      dim: '#8a8a8a',
      faint: '#5a5a5a',
      accent: '#c6ff00',
      accentDeep: '#7f9e00',
      onAccent: '#000000',
      glow: '#f3ffc4',
      warn: '#ffb000',
      green: '#b8f03c',
      blue: '#7cc4ff',
      red: '#ff6b6b',
      code: '#d4ff4d',
      addBg: '#152008',
      delBg: '#2a1012',
      magenta: '#d7a8ff',
      cyan: '#5fe0d0',
    },
  },
  {
    id: 'indigo',
    name: 'Indigo',
    colors: {
      ink: '#101326',
      ground: '#151930',
      raised: '#1b1f3a',
      lift: '#232849',
      line: '#262b4d',
      lineStrong: '#3a4170',
      text: '#d9ddf2',
      bright: '#f1f3ff',
      dim: '#8a91b8',
      faint: '#5f678f',
      accent: '#a9b8ff',
      accentDeep: '#6f7fd1',
      onAccent: '#12152a',
      glow: '#eef1ff',
      warn: '#f2c078',
      green: '#7dd3c0',
      blue: '#8fc7ff',
      red: '#f29a9a',
      code: '#f2c078',
      addBg: '#17343a',
      delBg: '#3a2236',
      magenta: '#c4a8ff',
      cyan: '#7fd4e0',
    },
  },
  {
    id: 'ember',
    name: 'Ember',
    colors: {
      ink: '#0e0a07',
      ground: '#14100c',
      raised: '#1c1611',
      lift: '#261e17',
      line: '#2b221a',
      lineStrong: '#43352a',
      text: '#eee2d4',
      bright: '#fff8ef',
      dim: '#a08e7c',
      faint: '#6b5c4e',
      accent: '#ff7a3d',
      accentDeep: '#b8501f',
      onAccent: '#160b04',
      glow: '#ffd9c2',
      warn: '#ffd23f',
      green: '#a9d46a',
      blue: '#82b8e8',
      red: '#ff5c5c',
      code: '#ffb27a',
      addBg: '#1d2410',
      delBg: '#331410',
      magenta: '#e29ad6',
      cyan: '#6fd0c0',
    },
  },
  {
    id: 'sakura',
    name: 'Sakura',
    colors: {
      ink: '#120c12',
      ground: '#181018',
      raised: '#20161f',
      lift: '#2a1d29',
      line: '#2f212e',
      lineStrong: '#4a3447',
      text: '#f0e4ee',
      bright: '#fff6fc',
      dim: '#a68ea2',
      faint: '#6e5a6b',
      accent: '#ff8fbf',
      accentDeep: '#c0588a',
      onAccent: '#1a0812',
      glow: '#ffe0ef',
      warn: '#ffc56b',
      green: '#8fdcb0',
      blue: '#93bfff',
      red: '#ff7676',
      code: '#ffb3d6',
      addBg: '#13261d',
      delBg: '#3a1420',
      magenta: '#d9a6ff',
      cyan: '#7fd8e0',
    },
  },
  {
    id: 'paper',
    name: 'Paper',
    light: true,
    colors: {
      ink: '#eceae3',
      ground: '#f7f6f2',
      raised: '#ffffff',
      lift: '#e6e3da',
      line: '#dedbd2',
      lineStrong: '#c6c2b6',
      text: '#2a2924',
      bright: '#0d0d0b',
      dim: '#6f6c63',
      faint: '#9b978c',
      accent: '#2f5bea',
      accentDeep: '#1f3fae',
      onAccent: '#ffffff',
      glow: '#9db2ff',
      warn: '#c27a00',
      green: '#2f8a3e',
      blue: '#1f6fd1',
      red: '#c83c3c',
      code: '#a3460f',
      addBg: '#dff0d8',
      delBg: '#f8dcdc',
      magenta: '#9a3fc0',
      cyan: '#13858a',
    },
  },
]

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
  return vars
}

/** The terminal's colours (xterm's ITheme). */
export function termTheme(theme: Theme) {
  const c = theme.colors
  const toward = theme.light ? '#000000' : '#ffffff'
  const hues = { red: c.red, green: c.green, yellow: c.warn, blue: c.blue, magenta: c.magenta, cyan: c.cyan }
  const bright = Object.fromEntries(
    Object.entries(hues).map(([k, v]) => ['bright' + k[0].toUpperCase() + k.slice(1), mix(v, toward, 0.3)]),
  )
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
