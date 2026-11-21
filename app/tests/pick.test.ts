// Where in the source a picked element is written (src/shared/pick.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { lineOf, resolveSource, sourceOf, sourceText } from '../src/shared/pick.ts'
import type { PickedElement } from '../src/shared/pick.ts'

const el = (o: Partial<PickedElement>): PickedElement => ({ box: { x: 0, y: 0, width: 1, height: 1 }, selector: '', text: '', html: '', tag: 'div', id: '', classes: [], components: [], at: '', ...o })

test('a file the page names is found in the working folder', () => {
  const files = new Set(['src/components/AppButton.vue', 'app/javascript/src/components/atoms/Btn.vue'])
  const exists = (p: string) => files.has(p)
  assert.equal(resolveSource('/w/src/components/AppButton.vue', '/w', exists), 'src/components/AppButton.vue')
  assert.equal(resolveSource('/w/src/components/AppButton.vue?vue&type=script', '/w', exists), 'src/components/AppButton.vue', '問い合わせ文字列は落とす')
  assert.equal(resolveSource('/w/src/Missing.vue', '/w', exists), null)
  // A dev server in a container names its own path: the file here ends the same.
  assert.equal(resolveSource('/usr/src/app/app/javascript/src/components/atoms/Btn.vue', '/w', exists), 'app/javascript/src/components/atoms/Btn.vue')
  assert.equal(resolveSource('/elsewhere/Btn.vue', '/w', exists), null, '名前だけの一致では決めない')
  assert.equal(resolveSource('/x/../../etc/passwd', '/w', () => true), 'x/etc/passwd', '.. は捨てる: フォルダの外には出ない')
})

test('the line where an element is written: by its id, its classes, its text', () => {
  const sfc = ['<template>', '  <form class="chat">', '    <input id="q" type="text" />', '    <button class="ghost">Cancel</button>', '    <button', '      class="app-button primary"', '      type="submit"', '    >', '      Send', '    </button>', '  </form>', '</template>'].join('\n')
  assert.equal(lineOf(sfc, el({ tag: 'input', id: 'q' })), 3)
  assert.equal(lineOf(sfc, el({ tag: 'button', classes: ['app-button', 'primary'], text: 'Send' })), 5, '属性が数行にわたるタグ')
  assert.equal(lineOf(sfc, el({ tag: 'button', classes: ['ghost'], text: 'Cancel' })), 4)
  assert.equal(lineOf(sfc, el({ tag: 'form' })), 2, '1 か所しかなければそこ')
  assert.equal(lineOf(sfc, el({ tag: 'button' })), null, '手がかりなしで 2 か所あれば当てずっぽうは言わない')
  assert.equal(lineOf(sfc, el({ tag: 'table' })), null)
  assert.equal(lineOf('<div class="app-buttons">x</div>\n<div class="app-button">y</div>', el({ tag: 'div', classes: ['app-button'] })), 2, 'クラス名は語として一致')
})

test('the playground\'s own button is found on its line', () => {
  const file = readFileSync(join(import.meta.dirname, '../../playground/src/components/AppButton.vue'), 'utf8')
  assert.equal(lineOf(file, el({ tag: 'button', classes: ['app-button'], text: 'Send' })), 6)
})

test('where an element is written: the nearest component whose file is here', () => {
  const files: Record<string, string> = { 'src/components/AppButton.vue': '<template>\n  <button class="app-button"><slot /></button>\n</template>', 'src/views/AskView.vue': '<template><ChatBox /></template>' }
  const exists = (p: string) => p in files
  const read = (p: string) => files[p] ?? null
  const button = el({ tag: 'button', classes: ['app-button'], components: [{ name: 'AppButton', file: '/w/src/components/AppButton.vue' }, { name: 'ChatBox', file: '/w/src/components/ChatBox.vue' }, { name: 'AskView', file: '/w/src/views/AskView.vue' }] })
  const s = sourceOf(button, '/w', exists, read)!
  assert.deepEqual(s, { file: 'src/components/AppButton.vue', line: 2, component: 'AppButton', parents: ['ChatBox', 'AskView'] })
  assert.equal(sourceText(s), '`src/components/AppButton.vue:2` (AppButton, in ChatBox < AskView)')

  // A library's component has no file here: the next one up that has is named, with no line claimed for a tag it does not write.
  const link = el({ tag: 'a', components: [{ name: 'RouterLink', file: '/w/node_modules/vue-router/RouterLink.vue' }, { name: 'AskView', file: '/w/src/views/AskView.vue' }] })
  assert.deepEqual(sourceOf(link, '/w', exists, read), { file: 'src/views/AskView.vue', line: null, component: 'AskView', parents: [] })
  assert.equal(sourceText(sourceOf(link, '/w', exists, read)!), '`src/views/AskView.vue` (AskView)')

  assert.equal(sourceOf(el({ tag: 'p' }), '/w', exists, read), null, 'ページが何も言わなければ何も足さない')
})

test('a mark a development tool left on the element says the line outright', () => {
  const exists = (p: string) => p === 'src/views/AskView.vue'
  const s = sourceOf(el({ tag: 'h1', at: 'src/views/AskView.vue:12:5', components: [{ name: 'AskView', file: '/w/src/views/AskView.vue' }] }), '/w', exists, () => null)
  assert.deepEqual(s, { file: 'src/views/AskView.vue', line: 12, component: 'AskView', parents: [] })
})
