// #123 in what an agent writes: a link to the issue or pull request, with a card on hover.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { render } from '../src/renderer/src/markdown.ts'

const refs = (text: string) => [...render(text).matchAll(/<a href="#" class="gh-ref" data-ref="(\d+)" interestfor="gh-card">#(\d+)<\/a>/g)].map((m) => {
  assert.equal(m[1], m[2])
  return Number(m[1])
})

test('numbers in prose become links, Japanese around them included', () => {
  assert.deepEqual(refs('受け付け（#22845「受け付けた検索」）と #22846'), [22845, 22846])
  assert.deepEqual(refs('担当は#22757の残り、#22898・#22866 (draft)'), [22757, 22898, 22866])
  assert.deepEqual(refs('- **自分**: #22656, #22834\n- #1'), [22656, 22834, 1])
})

test('not inside code, a link or a heading mark', () => {
  assert.deepEqual(refs('`#22845` and\n\n```\nfix #22846\n```'), [])
  assert.deepEqual(refs('[see #22845](https://example.com/pr)'), [])
  assert.deepEqual(refs('# Title\n\n## 2. Next'), [])
})

test('not part of a word, a path, an entity or a colour', () => {
  assert.deepEqual(refs('abc#12 page/#3 x-#4 ##5'), [])
  assert.deepEqual(refs('x:#16 issue.#15 @#21 a=#2 q+#12'), [])
  assert.deepEqual(refs('localhost:3000/?x=#2 www.example.com/page?x=#12 github.com/o/r/issues?q=is:open+#12'), [], 'リンクにならない URL の中')
  assert.deepEqual(refs('colours #1a2b3c and #fff, step #0 and #01'), [])
  assert.deepEqual(refs('&#123; stays a brace'), [])
  assert.deepEqual(refs('#12345678 is too long'), [])
})

test('emphasis around a number keeps it a link, whichever mark', () => {
  assert.deepEqual(refs('*#6* and _#7_ and **#8**'), [6, 7, 8])
})

test('the link text is the number as written; the rest of the line is untouched', () => {
  const html = render('Merged #42.')
  assert.match(html, /Merged <a [^>]*>#42<\/a>\./)
})

// owner/name#123: a number of another repository, as GitHub writes it.
const named = (text: string) => [...render(text).matchAll(/<a href="#" class="gh-ref" data-ref="(\d+)"(?: data-repo="([^"]+)")? interestfor="gh-card">([^<]+)<\/a>/g)].map((m) => [m[2] ?? '', Number(m[1]), m[3]])

test('a number with its repository links to that repository, the whole reference as its text', () => {
  assert.deepEqual(named('see acme/widgets#123 and #45'), [
    ['acme/widgets', 123, 'acme/widgets#123'],
    ['', 45, '#45'],
  ], '_ の入った名前もひとつの参照')
  assert.deepEqual(named('担当はorg/app#7の、**a/b#3**'), [['org/app', 7, 'org/app#7'], ['a/b', 3, 'a/b#3']])
})

test('paths, links and code that only look like one stay as they are', () => {
  assert.deepEqual(named('path/to/file#12 ../a#5 a/./#4 x/../#6 github.com/a/b#12'), [], 'パスの途中や . だけの名前は参照ではない')
  assert.deepEqual(named('`a/b#1` and https://github.com/a/b#12 and [a/b#2](https://example.com)'), [], 'コードとリンクの中はそのまま')
  assert.deepEqual(named('a/b#12345678 is too long, a/b#1a2 is not a number'), [])
})
