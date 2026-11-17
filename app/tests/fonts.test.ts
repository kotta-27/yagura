// The fonts chosen in Settings, as the font stacks the window and the terminals are drawn in.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { familiesOf, fontStacks, MONO_DEFAULT, quoteFamily, stackFor, TERM_DEFAULT, UI_DEFAULT } from '../src/renderer/src/fonts.ts'

test('nothing chosen leaves the defaults', () => {
  assert.deepEqual(fontStacks({}), { ui: null, mono: null, term: TERM_DEFAULT })
  assert.deepEqual(fontStacks({ font_ui: '  ', font_mono: '' }), { ui: null, mono: null, term: TERM_DEFAULT })
})

test('a chosen font goes first, with Japanese falling back as by default', () => {
  const s = fontStacks({ font_ui: 'Helvetica Neue', font_mono: 'SF Mono' })
  assert.equal(s.ui, `"Helvetica Neue", 'Zen Kaku Gothic New', 'Hiragino Sans', sans-serif`)
  assert.equal(s.mono, `"SF Mono", ui-monospace, Menlo, monospace`)
  assert.equal(s.term, `"SF Mono", 'Zen Kaku Gothic New', Menlo, monospace`)
})

test('the two choices are independent', () => {
  assert.equal(fontStacks({ font_ui: 'Avenir' }).mono, null)
  assert.equal(fontStacks({ font_ui: 'Avenir' }).term, TERM_DEFAULT)
  assert.equal(fontStacks({ font_mono: 'Menlo' }).ui, null)
})

test('a family name stays one CSS string whatever it holds', () => {
  assert.equal(quoteFamily('Font "X"'), '"Font \\"X\\""')
  assert.equal(quoteFamily('a\\b'), '"a\\\\b"')
  assert.equal(quoteFamily('two\nlines'), '"two lines"')
  // Nothing a name holds ends the string early and adds a family (or a declaration) of its own.
  assert.equal(fontStacks({ font_ui: 'x", serif; color: red; "' }).ui?.startsWith('"x\\", serif; color: red; \\""'), true)
})

test('the stack a font would be drawn in, the default included, for showing it before it is chosen', () => {
  assert.equal(stackFor('ui', 'Georgia'), fontStacks({ font_ui: 'Georgia' }).ui)
  assert.equal(stackFor('mono', 'Menlo'), fontStacks({ font_mono: 'Menlo' }).mono)
  assert.equal(stackFor('ui', ''), UI_DEFAULT)
  assert.equal(stackFor('mono', ''), MONO_DEFAULT)
})

test('the defaults here are the ones style.css draws the window in', () => {
  const css = readFileSync(new URL('../src/renderer/src/style.css', import.meta.url), 'utf8')
  assert.ok(css.includes(`--ui: ${UI_DEFAULT};`), '--ui')
  assert.ok(css.includes(`--mono: ${MONO_DEFAULT};`), '--mono')
})

test('installed families are offered once each, sorted, without hidden system ones', () => {
  assert.deepEqual(familiesOf(['Menlo', '.SF NS', 'Avenir', 'Menlo', ' ', 'avenir next']), ['Avenir', 'avenir next', 'Menlo'])
})
