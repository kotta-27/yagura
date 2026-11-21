// What Changes says around the code: the lines left out between hunks, and where a wrapped line hangs from.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hiddenBefore, leadOf, parsePatch } from '../src/renderer/src/diff.ts'

const hunk = (range: string) => ({ range, context: '', lines: [] })

test('the unchanged lines left out above each hunk: from the top, then since the hunk before', () => {
  const hunks = [hunk('@@ -4,6 +4,7 @@'), hunk('@@ -21,9 +22,10 @@'), hunk('@@ -30,3 +32,3 @@')]
  assert.equal(hiddenBefore(hunks, 0), 3, '1〜3 行目')
  assert.equal(hiddenBefore(hunks, 1), 11, '10〜20 行目')
  assert.equal(hiddenBefore(hunks, 2), 0, '前の hunk のすぐ下')
})

test('a hunk from the first line, a new file and lines only added leave nothing out wrongly', () => {
  assert.equal(hiddenBefore([hunk('@@ -1,17 +1,23 @@')], 0), 0)
  assert.equal(hiddenBefore([hunk('@@ -0,0 +1,3 @@')], 0), 0, '新しいファイル')
  // "-5,0": three lines added after line 5; a single-line range has no count.
  assert.equal(hiddenBefore([hunk('@@ -1 +1 @@'), hunk('@@ -5,0 +6,3 @@')], 1), 4, '2〜5 行目')
})

test('it reads the ranges git writes', () => {
  const [f] = parsePatch('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -10,2 +10,2 @@ fn()\n d\n-e\n+f\n')
  assert.deepEqual([hiddenBefore(f.hunks, 0), hiddenBefore(f.hunks, 1)], [0, 7])
})

test('the indent a wrapped line hangs from, in columns', () => {
  assert.equal(leadOf('const a = 1'), 0)
  assert.equal(leadOf('    return x'), 4)
  assert.equal(leadOf('\t\tx'), 8)
  assert.equal(leadOf('  \tx'), 4, 'タブは次の 4 の倍数まで')
  assert.equal(leadOf('      '), 6, '空白だけの行')
})
