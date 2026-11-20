// Which check scenarios a change calls for (scripts/scenario-map.mjs).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error: a script of the check runner, without types
import { pick, sourcesRun } from '../scripts/scenario-map.mjs'

const ALL = ['council', 'tabs', 'team', 'usage']
const R = 'app/src/renderer/src'
const MAP = {
  sources: [`${R}/store.ts`, `${R}/team.ts`, `${R}/components/TeamPane.vue`, `${R}/usage.ts`, `${R}/components/Orphan.vue`],
  files: {
    council: [`${R}/store.ts`],
    tabs: [`${R}/store.ts`],
    team: [`${R}/store.ts`, `${R}/team.ts`, `${R}/components/TeamPane.vue`],
    usage: [`${R}/store.ts`, `${R}/usage.ts`],
  },
}

test('a file runs the scenarios that ran it', () => {
  const p = pick(MAP, [`${R}/team.ts`, `${R}/usage.ts`], ALL)
  assert.deepEqual(p.names, ['team', 'usage'])
  assert.equal(p.all, false)
  assert.deepEqual(p.why, [`${R}/team.ts: team`, `${R}/usage.ts: usage`])
})

test('a changed scenario runs itself; one that no longer exists is left out', () => {
  assert.deepEqual(pick(MAP, ['app/scripts/scenarios/tabs.mjs', 'app/scripts/scenarios/gone.mjs'], ALL).names, ['tabs'])
})

test('what every scenario runs, or the page cannot see, runs them all', () => {
  for (const p of [`${R}/store.ts`, 'app/src/main/index.ts', 'app/src/preload/index.ts', 'app/src/shared/themes.ts', 'bridge/src/main.ts', 'app/scripts/check.mjs', 'app/package.json']) {
    const got = pick(MAP, [`${R}/team.ts`, p], ALL)
    assert.deepEqual(got.names, ALL, p)
    assert.equal(got.all, true, p)
    assert.match(got.why[0], new RegExp(p.replace(/[.\/]/g, '\\$&')))
  }
})

test('a page file the map does not know (new, or styles) runs them all', () => {
  assert.equal(pick(MAP, [`${R}/components/New.vue`], ALL).all, true)
  assert.equal(pick(MAP, [`${R}/style.css`], ALL).all, true)
  assert.match(pick(MAP, [`${R}/style.css`], ALL).why[0], /not in the scenario map/)
})

test('a file no scenario runs is said to be so; files outside the app call for none', () => {
  const p = pick(MAP, [`${R}/components/Orphan.vue`, 'README.md', 'app/tests/team.test.ts', '.claude/hooks/verify.ts', 'tui/src/app.rs'], ALL)
  assert.deepEqual(p.names, [])
  assert.deepEqual(p.why, [`${R}/components/Orphan.vue: no scenario runs it`])
})

test('a scenario the map has never run goes along with any narrowed run', () => {
  const p = pick(MAP, [`${R}/team.ts`], [...ALL, 'brand-new'])
  assert.deepEqual(p.names, ['team', 'brand-new'])
  assert.match(p.why.at(-1), /not in the map yet.*brand-new/)
  assert.deepEqual(pick(MAP, ['README.md'], [...ALL, 'brand-new']).names, [], '流すものが無いときは、それも流さない')
})

test('without a map, all of them', () => {
  assert.equal(pick(null, [`${R}/team.ts`], ALL).all, true)
})

test('the files whose functions ran: the script as a whole and functions not called are left out', () => {
  const read = (url: string) => (url === 'file:///out/index.js' ? { sourceAt: (o: number) => (o < 100 ? 'app/src/renderer/src/a.ts' : o < 200 ? 'app/src/renderer/src/b.ts' : null) } : null)
  const fn = (startOffset: number, count: number) => ({ functionName: 'f', ranges: [{ startOffset, endOffset: startOffset + 10, count }] })
  const coverage = [
    { url: 'file:///out/index.js', functions: [fn(0, 1), fn(150, 1), fn(40, 0), fn(250, 1), fn(160, 3)] },
    { url: 'devtools://something', functions: [fn(10, 1)] },
  ]
  assert.deepEqual(sourcesRun(coverage, read), ['app/src/renderer/src/b.ts'], 'a.ts は呼ばれていない（先頭はスクリプト全体）')
})
