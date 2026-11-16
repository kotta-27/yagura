// How the keys an agent names reach the page (browser_press), and where a route path leads (browser_visit).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyEventOf, routeUrl } from '../src/main/browser.ts'

test('named keys carry their codes, and Enter types a return', () => {
  assert.deepEqual(keyEventOf('Enter'), { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', modifiers: 0 })
  assert.deepEqual(keyEventOf('Tab'), { key: 'Tab', code: 'Tab', keyCode: 9, text: undefined, modifiers: 0 })
  assert.equal(keyEventOf('esc')?.key, 'Escape', 'short names and any case')
  assert.equal(keyEventOf('arrowdown')?.keyCode, 40)
  assert.deepEqual(keyEventOf('Space'), { key: ' ', code: 'Space', keyCode: 32, text: ' ', modifiers: 0 })
})

test('modifiers add up; with Control or Meta nothing is typed', () => {
  assert.deepEqual(keyEventOf('Shift+Tab'), { key: 'Tab', code: 'Tab', keyCode: 9, text: undefined, modifiers: 8 })
  assert.deepEqual(keyEventOf('Meta+a'), { key: 'a', code: 'KeyA', keyCode: 65, text: undefined, modifiers: 4 })
  assert.deepEqual(keyEventOf('Shift+a'), { key: 'A', code: 'KeyA', keyCode: 65, text: 'A', modifiers: 8 })
  assert.equal(keyEventOf('Control+Alt+Delete')?.modifiers, 3)
  assert.deepEqual(keyEventOf('Control++'), { key: '+', code: '', keyCode: 0, text: undefined, modifiers: 2 })
})

test('single characters type themselves', () => {
  assert.deepEqual(keyEventOf('7'), { key: '7', code: 'Digit7', keyCode: 55, text: '7', modifiers: 0 })
  assert.deepEqual(keyEventOf('あ'), { key: 'あ', code: '', keyCode: 0, text: 'あ', modifiers: 0 })
})

test('what it does not know is refused, not guessed', () => {
  assert.equal(keyEventOf('Hyper+a'), null)
  assert.equal(keyEventOf('Enterr'), null)
  assert.equal(keyEventOf(''), null)
})

test('a route path goes after #/ in an app routed in the fragment', () => {
  assert.equal(routeUrl('http://localhost:5390/#/list', '/sign-in'), 'http://localhost:5390/#/sign-in')
  assert.equal(routeUrl('http://localhost:5390/#/', 'sign-in'), 'http://localhost:5390/#/sign-in', '先頭の / はなくてもよい')
  assert.equal(routeUrl('http://localhost:5390/app/index.html#/a?b=1', '/c'), 'http://localhost:5390/app/index.html#/c', 'パス部分はそのまま')
  assert.equal(routeUrl('http://localhost:8080/#!/home', '/about'), 'http://localhost:8080/#!/about', 'hashbang も')
  assert.equal(routeUrl('file:///w/spa.html#/a', '/b'), 'file:///w/spa.html#/b', 'ローカルのファイルでも')
})

test('otherwise it replaces the path; URLs and odd pages stay as they are', () => {
  assert.equal(routeUrl('http://localhost:3000/products/1?x=1#top', '/cart'), 'http://localhost:3000/cart')
  assert.equal(routeUrl('http://localhost:3000/#section', '/cart'), 'http://localhost:3000/cart', 'ただのアンカーは hash ルーティングではない')
  assert.equal(routeUrl('http://localhost:3000/', 'https://example.com/x'), 'https://example.com/x')
  assert.equal(routeUrl('about:blank', '/x'), '/x', 'origin のないページでは組み立てない')
})

// ── recordings (browser_record_stop) ─────────────────────────
const { recordingReport } = await import('../src/main/browser.ts')
type Rec = Parameters<typeof recordingReport>[0]
const frames = (until: number, gap = 16.7) => Array.from({ length: Math.floor(until / gap) }, (_, i) => Math.round(i * gap * 10) / 10)
const base = (o: Partial<Rec> = {}): Rec => ({ selector: null, frames: frames(1000), texts: [[0, 10]], looks: [], animations: [], longTasks: [], shift: 0, end: 1000, visible: true, ...o })

test('even frames read as smooth; a long gap is a hitch, with its time', () => {
  assert.match(recordingReport(base()), /Frames: smooth \(\d+ frames, 6\d per second; gap median 16\.\dms/)
  const held = [...frames(500), 620, ...frames(1000).filter((t) => t > 620)]
  const report = recordingReport(base({ frames: held }))
  assert.match(report, /Frames: NOT SMOOTH — 1 hitch over 50ms/)
  assert.match(report, /Hitches: 1\d\d(\.\d)?ms before 0\.62s/)
})

test('no frames at all is said plainly, not called smooth', () => {
  assert.match(recordingReport(base({ frames: [] })), /Frames: none were drawn/)
})

test('an element changing over many frames animated; in one step it jumped', () => {
  const fading: [number, string][] = [[0, 'gone'], ...[0.2, 0.4, 0.6, 0.8, 1].map((o, i): [number, string] => [100 + i * 40, `10|20|160|90|${o.toFixed(2)}|none`])]
  const animated = recordingReport(base({ selector: 'ul[role=menu]', looks: fading }))
  assert.match(animated, /Watched element: ANIMATED — changed over 5 frames in a row, 0\.10s–0\.26s: appeared, then opacity 0\.20 → 1\.00/)
  const jumped = recordingReport(base({ selector: '#box', looks: [[0, '0|0|50|50|1.00|none'], [300, '200|0|50|50|1.00|none']] }))
  assert.match(jumped, /Watched element: JUMPED — changed at once \(no in-between frames\)\n  0\.30s: moved \(0,0\) → \(200,0\)/)
  // A box that grows as lines wrap, now and then: several changes, but each at once.
  const growing: [number, string][] = [[0, '0|0|500|20|1.00|none'], [240, '0|0|500|40|1.00|none'], [900, '0|0|500|60|1.00|none'], [1650, '0|0|500|80|1.00|none']]
  assert.match(recordingReport(base({ selector: '#answer', looks: growing })), /JUMPED — changed at once \(no in-between frames\) 3 separate times\n  0\.24s: resized 500×20 → 500×40/)
  const slid: [number, string][] = [[0, '0|0|50|50|1.00|none'], ...[1, 2, 3, 4].map((i): [number, string] => [500 + i * 17, `${i * 50}|0|50|50|1.00|none`])]
  assert.match(recordingReport(base({ selector: '#box', looks: slid })), /ANIMATED — changed over 4 frames in a row, 0\.52s–0\.57s: moved \(0,0\) → \(200,0\)/)
  assert.match(recordingReport(base({ selector: '#nope', looks: [[0, 'gone']] })), /Watched element: did not change \(never found\)/)
})

test('animations the browser ran are listed with their length', () => {
  const report = recordingReport(base({ animations: [{ name: 'transition opacity', target: 'ul.menu', duration: 200, iterations: 1, first: 120, last: 300 }] }))
  assert.match(report, /Animations: 1 ran\n  transition opacity on ul\.menu \(200ms\), seen 0\.12s–0\.30s/)
  assert.match(recordingReport(base()), /Animations: no CSS animation/)
})

test('text arriving evenly vs with a stall', () => {
  const even: [number, number][] = [[0, 0], ...Array.from({ length: 20 }, (_, i): [number, number] => [100 + i * 40, (i + 1) * 4])]
  const smooth = recordingReport(base({ texts: even }))
  assert.match(smooth, /Text: 20 updates from 0\.10s to 0\.86s, 0 → 80 characters; pause median 40ms, longest 40ms/)
  assert.doesNotMatch(smooth, /Stalls/)
  const stalled: [number, number][] = [...even.slice(0, 10), [1300, 44], [1340, 48]]
  assert.match(recordingReport(base({ texts: stalled })), /Stalls \(500ms or more\): 0\.88s before 1\.30s/)
})

test('long tasks and layout shift', () => {
  const report = recordingReport(base({ longTasks: [[400, 120], [700, 60]], shift: 0.25 }))
  assert.match(report, /Long tasks: 2 \(.* 180ms in all; longest 120ms at 0\.40s\)/)
  assert.match(report, /Layout shift: 0\.250 — content jumped around/)
})

test('a viewport resized while recording is reported, and motion during it is marked', () => {
  const slid: [number, string][] = [[0, '35|0|500|40|1.00|none'], ...[1, 2, 3, 4].map((i): [number, string] => [890 + i * 9, `${35 + i * 20}|0|500|40|1.00|none`])]
  const views: [number, string][] = [[0, '676×804'], [890, '720×804'], [930, '829×804']]
  const report = recordingReport(base({ selector: '#answer', looks: slid, views }))
  assert.match(report, /Viewport: resized 676×804 → 829×804 between 0\.89s and 0\.93s \(the pane changed size/)
  assert.match(report, /ANIMATED — .* \(while the viewport was being resized\)/)
  assert.doesNotMatch(recordingReport(base({ views: [[0, '676×804']] })), /Viewport:/, '変わらなければ書かない')
})

// ── the player (browser_record_stop) ─────────────────────────
const { recordingMarkers, playerHtml } = await import('../src/main/browser.ts')

test('marks: hitches, stalls, animations, how the watched element changed, long tasks, resizes — in time order', () => {
  const looks: [number, string][] = [[0, 'gone'], [100, '0|0|10|10|0.20|none'], [120, '0|0|10|10|0.60|none'], [140, '0|0|10|10|1.00|none'], [900, '50|0|10|10|1.00|none']]
  const marks = recordingMarkers(base({
    selector: '.menu',
    frames: [0, 16, 32, 300, 316],
    texts: [[0, 0], [400, 4], [1200, 8]],
    looks,
    animations: [{ name: 'transition opacity', target: 'ul.menu', duration: 200, iterations: 1, first: 100, last: 140 }],
    longTasks: [[250, 80]],
    views: [[0, '600×800'], [700, '700×800']],
  }))
  assert.deepEqual(marks.map((m) => [m.kind, m.t, m.until ?? null]), [
    ['hitch', 32, 300],
    ['animation', 100, 140],
    ['motion', 100, 140],
    ['longtask', 250, 330],
    ['stall', 400, 1200],
    ['resize', 700, null],
    ['jump', 900, null],
  ])
  assert.equal(marks.find((m) => m.kind === 'motion')!.label, '.menu animated: appeared')
  assert.equal(marks.find((m) => m.kind === 'jump')!.label, '.menu jumped: moved (0,0) → (50,0)')
  assert.equal(marks.find((m) => m.kind === 'stall')!.label, 'No new text for 0.80s')
  assert.deepEqual(recordingMarkers(base()), [], '何も起きなければ目印はない')
})

test('the player carries its data safely, whatever the page was called or said', () => {
  const html = playerHtml({
    title: 'A <b>&</b> page',
    url: 'http://localhost/',
    duration: 1200,
    frames: [{ t: 0, file: 'frames/00000.jpg' }, { t: 40, file: 'frames/00001.jpg' }],
    markers: [{ t: 400, until: 1200, kind: 'stall', label: '</script><script>alert(1)</script>' }],
    report: 'Frames: smooth ',
  })
  assert.match(html, /<title>Recording — A &lt;b>&amp;&lt;\/b> page<\/title>/)
  assert.doesNotMatch(html, /<\/script><script>alert/, 'ページ由来の文字列で script を閉じられない')
  const json = /<script type="application\/json" id="data">(.*)<\/script>/.exec(html)![1]
  const data = JSON.parse(json)
  assert.equal(data.markers[0].label, '</script><script>alert(1)</script>', '中身はそのまま読める')
  assert.equal(data.frames.length, 2)
  assert.equal(data.report, 'Frames: smooth ')
})
