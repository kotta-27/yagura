// The colour themes: every one complete, and the lookups that fall back to the default.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_THEME, THEMES, cssVars, mix, termTheme, themeById } from '../src/shared/themes.ts'

test('every theme names every colour, as #rrggbb', () => {
  const keys = Object.keys(THEMES[0].colors).sort()
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length, 'ids are unique')
  for (const t of THEMES) {
    assert.deepEqual(Object.keys(t.colors).sort(), keys, t.id)
    for (const [k, v] of Object.entries(t.colors)) assert.match(v, /^#[0-9a-f]{6}$/, `${t.id}.${k}`)
  }
})

test('an unknown or missing id is the default', () => {
  assert.equal(themeById(undefined).id, DEFAULT_THEME)
  assert.equal(themeById('nope').id, DEFAULT_THEME)
  assert.equal(themeById('paper').id, 'paper')
})

test('the page variables and the terminal', () => {
  const v = cssVars(themeById('night'))
  assert.equal(v['--line-strong'], '#333333')
  assert.equal(v['--accent-rgb'], '198, 255, 0')
  assert.equal(v['--wash-rgb'], '255, 255, 255')
  assert.equal(cssVars(themeById('paper'))['--wash-rgb'], '0, 0, 0')
  assert.equal(mix('#000000', '#ffffff', 0.5), '#808080')
  const term = termTheme(themeById('night'))
  assert.equal(term.background, themeById('night').colors.ground)
  assert.match(term.brightRed, /^#[0-9a-f]{6}$/)
})
