// Colours for code, by Shiki. Its CSS-variables theme gives each token a colour of var(--shiki-token-*),
// which the yagura theme fills (themes.ts), so code takes the hues of whichever theme is on, light or dark.
// Shiki and each language load the first time they are needed.

/** A piece of a line in one colour. */
export interface Tok {
  text: string
  /** A CSS colour (a var(--shiki-…) reference); none: the text's own. */
  color?: string
  italic?: boolean
  bold?: boolean
}

/** A piece of a line as drawn: its colour, and whether it is in the part that differs from the other side. */
export interface Piece extends Tok {
  mark: boolean
}

// Each language is listed here (not found by name at run time) so that the bundler makes one chunk of each.
const LANGS: Record<string, () => Promise<{ default: unknown }>> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  vue: () => import('shiki/langs/vue.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  jsonc: () => import('shiki/langs/jsonc.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  scss: () => import('shiki/langs/scss.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  erb: () => import('shiki/langs/erb.mjs'),
  haml: () => import('shiki/langs/haml.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  clojure: () => import('shiki/langs/clojure.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  graphql: () => import('shiki/langs/graphql.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  make: () => import('shiki/langs/make.mjs'),
}

const BY_EXT: Record<string, string> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  vue: 'vue', json: 'json', jsonc: 'jsonc', css: 'css', scss: 'scss', html: 'html', htm: 'html',
  md: 'markdown', markdown: 'markdown', yml: 'yaml', yaml: 'yaml', toml: 'toml',
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript',
  py: 'python', rb: 'ruby', rake: 'ruby', gemspec: 'ruby', ru: 'ruby', erb: 'erb', haml: 'haml',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', sql: 'sql',
  clj: 'clojure', cljs: 'clojure', cljc: 'clojure', edn: 'clojure', bb: 'clojure',
  xml: 'xml', svg: 'xml', graphql: 'graphql', gql: 'graphql',
}
const BY_NAME: Record<string, string> = {
  Dockerfile: 'docker', Gemfile: 'ruby', Rakefile: 'ruby', Makefile: 'make', '.zshrc': 'shellscript', '.bashrc': 'shellscript',
}

/** The language of a file, from its name; null when it is not one coloured here. */
export function langOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (BY_NAME[name]) return BY_NAME[name]
  if (/^Dockerfile\./.test(name)) return 'docker'
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (BY_EXT[name.slice(dot + 1).toLowerCase()] ?? null) : null
}

/**
 * A line's colours cut where its marked part (from..to) starts and stops, so the mark can lie over
 * the colours. Without a mark (from === to) the colours come back as they are.
 */
export function piecesOf(toks: Tok[], from: number, to: number): Piece[] {
  const out: Piece[] = []
  let at = 0
  for (const t of toks) {
    const end = at + t.text.length
    // The token's own cuts: at most the two ends of the mark, where they fall inside it.
    const cuts = [at, ...[from, to].filter((x) => from < to && x > at && x < end), end]
    for (let i = 0; i + 1 < cuts.length; i++) {
      const text = t.text.slice(cuts[i] - at, cuts[i + 1] - at)
      if (text) out.push({ ...t, text, mark: from < to && cuts[i] >= from && cuts[i + 1] <= to })
    }
    at = end
  }
  return out
}

type Highlighter = Awaited<ReturnType<typeof import('shiki/core').createHighlighterCore>>
const THEME = 'yagura'
let core: Promise<Highlighter> | null = null
const loading = new Map<string, Promise<boolean>>()

function highlighter(): Promise<Highlighter> {
  core ??= (async () => {
    const [{ createHighlighterCore, createCssVariablesTheme }, { createJavaScriptRegexEngine }] = await Promise.all([import('shiki/core'), import('shiki/engine/javascript')])
    // The JavaScript engine: no WebAssembly to load; `forgiving` skips the rare pattern it can't run rather than failing the file.
    return createHighlighterCore({ themes: [createCssVariablesTheme({ name: THEME })], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) })
  })()
  return core
}

function ready(h: Highlighter, lang: string): Promise<boolean> {
  let p = loading.get(lang)
  if (!p) {
    p = LANGS[lang]()
      .then((m) => h.loadLanguage(m.default as Parameters<Highlighter['loadLanguage']>[0]))
      .then(() => true, () => false)
    loading.set(lang, p)
  }
  return p
}

/** Lines longer than this are left in the text's colour (a minified file would take long and say little). */
const LONGEST = 2000

/**
 * The colours of a run of lines of a file, line by line; null when its language is not coloured here
 * or could not be loaded. The lines are read together, so what spans lines (a comment, a string) is right.
 */
export async function tokenize(path: string, lines: string[]): Promise<Tok[][] | null> {
  const lang = langOf(path)
  if (!lang) return null
  const h = await highlighter()
  if (!(await ready(h, lang))) return null
  const read = h.codeToTokensBase(lines.join('\n'), { lang, theme: THEME, tokenizeMaxLineLength: LONGEST })
  return read.map((line) =>
    line.map((t) => ({
      text: t.content,
      color: t.color,
      // Shiki's font style is a set of bits: 1 italic, 2 bold.
      italic: !!(t.fontStyle && t.fontStyle & 1) || undefined,
      bold: !!(t.fontStyle && t.fontStyle & 2) || undefined,
    })),
  )
}
