// Colouring code in Changes: which files are coloured, how the colours meet the marked part of a line,
// and that Shiki's colours spell each line exactly. Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { langOf, piecesOf, tokenize } from '../src/renderer/src/highlight.ts'
import { syntaxVars, THEMES } from '../src/shared/themes.ts'

test('a file\'s language from its name; none for what is not coloured', () => {
  assert.equal(langOf('src/cart.ts'), 'typescript')
  assert.equal(langOf('app/views/items/show.html.erb'), 'erb')
  assert.equal(langOf('app/javascript/App.vue'), 'vue')
  assert.equal(langOf('src/core.cljc'), 'clojure')
  assert.equal(langOf('Gemfile'), 'ruby')
  assert.equal(langOf('docker/Dockerfile.dev'), 'docker')
  assert.equal(langOf('LICENSE'), null)
  assert.equal(langOf('.env'), null, '名前が . で始まるだけのものは拡張子と見ない')
  assert.equal(langOf('logo.png'), null)
})

const toks = [{ text: 'const', color: 'k' }, { text: ' ' }, { text: 'price', color: 'v' }, { text: ' = ' }, { text: '120', color: 'n' }]

test('without a mark, the colours come back as they are', () => {
  assert.deepEqual(piecesOf(toks, 0, 0).map((p) => [p.text, p.mark]), [['const', false], [' ', false], ['price', false], [' = ', false], ['120', false]])
})

test('the marked part is cut out of the tokens it falls in, keeping their colours', () => {
  // "const price = 120": the mark covers "ice = 1".
  const ps = piecesOf(toks, 8, 15)
  assert.equal(ps.map((p) => p.text).join(''), 'const price = 120', '文字は欠けない')
  assert.deepEqual(ps.filter((p) => p.mark).map((p) => [p.text, p.color]), [['ice', 'v'], [' = ', undefined], ['1', 'n']])
  assert.deepEqual(ps.filter((p) => !p.mark).map((p) => p.text), ['const', ' ', 'pr', '20'])
})

test('a mark over whole tokens, at the start or the end of the line', () => {
  assert.deepEqual(piecesOf(toks, 0, 5).filter((p) => p.mark).map((p) => p.text), ['const'])
  assert.deepEqual(piecesOf(toks, 14, 17).filter((p) => p.mark).map((p) => p.text), ['120'])
})

test('Shiki colours each line, the colours spelling it exactly, and what spans lines comes out right', async () => {
  const lines = ['const a = `one', 'two` // end', '/* note', 'still note */ let b = 1']
  const out = await tokenize('x.ts', lines)
  assert.ok(out)
  assert.deepEqual(out.map((l) => l.map((t) => t.text).join('')), lines)
  const colourOf = (line: number, text: string) => out[line].find((t) => t.text.includes(text))?.color
  assert.equal(colourOf(1, 'two'), colourOf(0, 'one'), '2 行にまたがる文字列')
  assert.equal(colourOf(3, 'still'), colourOf(2, 'note'), '2 行にまたがるコメント')
  assert.match(colourOf(0, 'const') ?? '', /var\(--shiki-token-keyword/)
  assert.equal(await tokenize('notes.unknownext', ['x']), null)
})

test('every theme gives each colour code is drawn in', () => {
  for (const t of THEMES) {
    for (const [k, v] of Object.entries(syntaxVars(t))) assert.match(v, /^(#[0-9a-f]{6}|transparent)$/i, `${t.id} ${k}`)
  }
})
