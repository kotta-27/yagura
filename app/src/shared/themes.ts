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
    id: 'mono',
    name: 'Mono',
    colors: {
      ink: '#0b0b0b',
      ground: '#111111',
      raised: '#181818',
      lift: '#222222',
      line: '#262626',
      lineStrong: '#3a3a3a',
      text: '#dcdcdc',
      bright: '#ffffff',
      dim: '#8c8c8c',
      faint: '#5c5c5c',
      accent: '#f5f5f5',
      accentDeep: '#9a9a9a',
      onAccent: '#000000',
      glow: '#ffffff',
      warn: '#ffb000',
      green: '#9fd49f',
      blue: '#a8c0e0',
      red: '#ff7a7a',
      code: '#e0e0e0',
      addBg: '#142014',
      delBg: '#241414',
      magenta: '#c8b0e0',
      cyan: '#a0d8d8',
    },
  },
  {
    id: 'phosphor',
    name: 'Phosphor',
    colors: {
      ink: '#020a04',
      ground: '#04100a',
      raised: '#08180f',
      lift: '#0e2216',
      line: '#12291b',
      lineStrong: '#1e3f2a',
      text: '#b8f5c8',
      bright: '#e6ffe9',
      dim: '#5fa673',
      faint: '#3a6b48',
      accent: '#33ff88',
      accentDeep: '#1ca85a',
      onAccent: '#001a0a',
      glow: '#ccffe0',
      warn: '#ffcc33',
      green: '#7dffb0',
      blue: '#66d9ff',
      red: '#ff6655',
      code: '#9dffc4',
      addBg: '#0a2a14',
      delBg: '#2a0e0c',
      magenta: '#c99cff',
      cyan: '#5ff0e0',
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
    id: 'cobalt',
    name: 'Cobalt',
    colors: {
      ink: '#071226',
      ground: '#0b1a33',
      raised: '#10223f',
      lift: '#172c4f',
      line: '#1a3055',
      lineStrong: '#2a4778',
      text: '#dbe6f7',
      bright: '#f5f9ff',
      dim: '#8399bd',
      faint: '#536a90',
      accent: '#ffd23f',
      accentDeep: '#b8941c',
      onAccent: '#1a1400',
      glow: '#fff2c2',
      warn: '#ff8a3d',
      green: '#6fe0a8',
      blue: '#7fb8ff',
      red: '#ff6b7a',
      code: '#ffe07a',
      addBg: '#0f2e2a',
      delBg: '#33172a',
      magenta: '#c9a0ff',
      cyan: '#5fd8e8',
    },
  },
  {
    id: 'dusk',
    name: 'Dusk',
    colors: {
      ink: '#0f0b1a',
      ground: '#140f22',
      raised: '#1b152c',
      lift: '#241c38',
      line: '#281f3e',
      lineStrong: '#3e3260',
      text: '#e4dcf5',
      bright: '#faf6ff',
      dim: '#9a8cbc',
      faint: '#635a82',
      accent: '#b28cff',
      accentDeep: '#7a58cc',
      onAccent: '#140a2a',
      glow: '#ece2ff',
      warn: '#ffb36b',
      green: '#7fd6b0',
      blue: '#8ab4ff',
      red: '#ff7a9a',
      code: '#d4b8ff',
      addBg: '#12281f',
      delBg: '#331428',
      magenta: '#e09cff',
      cyan: '#7ad4e8',
    },
  },
  {
    id: 'tide',
    name: 'Tide',
    colors: {
      ink: '#061217',
      ground: '#0a1a20',
      raised: '#0f222a',
      lift: '#152d36',
      line: '#183039',
      lineStrong: '#24495a',
      text: '#d4ecf2',
      bright: '#f0fbff',
      dim: '#7ea3ae',
      faint: '#4f707a',
      accent: '#4fd6e8',
      accentDeep: '#2a8fa0',
      onAccent: '#021418',
      glow: '#d6f8ff',
      warn: '#ffb86b',
      green: '#7be0a6',
      blue: '#7fb6ff',
      red: '#ff7f7f',
      code: '#8fe8f2',
      addBg: '#0e2a20',
      delBg: '#2e1418',
      magenta: '#c9a0ff',
      cyan: '#4fd6e8',
    },
  },
  {
    id: 'slate',
    name: 'Slate',
    colors: {
      ink: '#0e1116',
      ground: '#13171d',
      raised: '#191e26',
      lift: '#212731',
      line: '#252b35',
      lineStrong: '#38414f',
      text: '#d8dee8',
      bright: '#f5f8fc',
      dim: '#8792a3',
      faint: '#5a6372',
      accent: '#5cb8ff',
      accentDeep: '#3a7cc0',
      onAccent: '#04121f',
      glow: '#d8eeff',
      warn: '#f5b14c',
      green: '#73d18e',
      blue: '#8cc8ff',
      red: '#f07178',
      code: '#9ccfff',
      addBg: '#13281d',
      delBg: '#301619',
      magenta: '#c79af0',
      cyan: '#6fd6d6',
    },
  },
  {
    id: 'moss',
    name: 'Moss',
    colors: {
      ink: '#0b0f0a',
      ground: '#10150e',
      raised: '#161d13',
      lift: '#1e2619',
      line: '#222b1d',
      lineStrong: '#36442e',
      text: '#e0e8d4',
      bright: '#f7fbef',
      dim: '#8f9d80',
      faint: '#5d6852',
      accent: '#a3d977',
      accentDeep: '#6a9548',
      onAccent: '#0d1408',
      glow: '#e8ffd2',
      warn: '#f0b84a',
      green: '#8fd18a',
      blue: '#8ab8d8',
      red: '#e8806a',
      code: '#cde89a',
      addBg: '#172610',
      delBg: '#2e1712',
      magenta: '#d0a0c8',
      cyan: '#7cc8b8',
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
  {
    id: 'sand',
    name: 'Sand',
    light: true,
    colors: {
      ink: '#ebe3d3',
      ground: '#f6f0e4',
      raised: '#fffaf0',
      lift: '#e5dccb',
      line: '#ddd3bf',
      lineStrong: '#c4b79e',
      text: '#3a3127',
      bright: '#1a140c',
      dim: '#7a6d5c',
      faint: '#a49784',
      accent: '#16796f',
      accentDeep: '#0e5a52',
      onAccent: '#ffffff',
      glow: '#7fd0c6',
      warn: '#c2410c',
      green: '#3f7f2a',
      blue: '#2763a8',
      red: '#b8322c',
      code: '#8a4a12',
      addBg: '#e0ecd0',
      delBg: '#f4d8cf',
      magenta: '#8e3fa0',
      cyan: '#12807a',
    },
  },
  {
    id: 'snow',
    name: 'Snow',
    light: true,
    colors: {
      ink: '#e9edf2',
      ground: '#f5f7fa',
      raised: '#ffffff',
      lift: '#e3e8ee',
      line: '#dce2ea',
      lineStrong: '#c3ccd8',
      text: '#22303e',
      bright: '#0a121a',
      dim: '#66768a',
      faint: '#98a5b5',
      accent: '#6a3fe0',
      accentDeep: '#4d27b0',
      onAccent: '#ffffff',
      glow: '#b8a2ff',
      warn: '#c46a00',
      green: '#1f8a5a',
      blue: '#1f6fd1',
      red: '#c8323e',
      code: '#7a3fc0',
      addBg: '#dbf0e4',
      delBg: '#f8dde0',
      magenta: '#a03ab8',
      cyan: '#0f8590',
    },
  },
  {
    id: 'mint',
    name: 'Mint',
    light: true,
    colors: {
      ink: '#e4efe9',
      ground: '#f2f8f4',
      raised: '#ffffff',
      lift: '#dde9e2',
      line: '#d4e2da',
      lineStrong: '#b8cdc1',
      text: '#1f3329',
      bright: '#08140e',
      dim: '#5f7a6c',
      faint: '#91a99c',
      accent: '#0f8a5f',
      accentDeep: '#0a6646',
      onAccent: '#ffffff',
      glow: '#8fe0c0',
      warn: '#c25e00',
      green: '#2a8a3a',
      blue: '#1f6bb8',
      red: '#c43a3a',
      code: '#7a5a0f',
      addBg: '#d6efdc',
      delBg: '#f6dcd8',
      magenta: '#9a3fa8',
      cyan: '#0f7f8a',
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
