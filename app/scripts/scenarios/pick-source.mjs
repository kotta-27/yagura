// Selecting an element of a page (⇧⌘S) tells the agent where it is written, when the page says which component
// drew it: a Vue app served for development (the playground) names each component's file, and the line is found
// in that file. A page that says nothing (plain HTML) gets the elements as before, with no source claimed.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { workspace as ws } from '../check.mjs'

const PLAYGROUND = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'playground')
const PORT = 5393
const URL = `http://localhost:${PORT}/`

// The working folder holds the same source under another path than the page names (the page says where the
// dev server reads it, as a server in a container would): the file is found by how its path ends.
export const files = {
  'src/components/AppButton.vue': readFileSync(join(PLAYGROUND, 'src', 'components', 'AppButton.vue'), 'utf8'),
  'plain.html': '<!doctype html><style>body{margin:0;background:#fff}</style><button id="plain" style="margin:60px;padding:20px 40px">Plain</button>',
}
export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)

export default async (t) => {
  const { assert, wait } = t
  const vite = join(PLAYGROUND, 'node_modules', '.bin', 'vite')
  assert.ok(existsSync(vite), 'playground の依存が入っている（cd playground && npm install）')
  const server = spawn(vite, ['--port', String(PORT), '--strictPort'], { cwd: PLAYGROUND, stdio: 'ignore' })
  try {
    for (let i = 0; i < 50 && !(await fetch(URL).then((r) => r.ok).catch(() => false)); i++) await wait(200)
    await run(t)
  } finally {
    server.kill()
  }
}

async function run({ page, send, main, menu, wait, assert, shot, dir, ws: w, cwd, eventually }) {
  const agent = Object.values(w.panes).find((p) => p.type === 'agent').id
  const inPage = (code) => main(({ webContents }, c) => webContents.getAllWebContents().find((x) => x.getType() === 'webview').executeJavaScript(c), code)
  /** Selects the element matching `selector` by pointing at it and clicking, as a user would; the note it attached. */
  const pick = async (selector) => {
    await wait(700)
    await menu('select')
    await page.waitForSelector('div.pick', { timeout: 8000 })
    await wait(300)
    const stage = await page.locator('.slot:visible webview').first().evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width } })
    const at = await inPage(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, inner: innerWidth } })()`)
    const k = stage.width / at.inner
    await page.mouse.move(stage.x + at.x * k - 2, stage.y + at.y * k - 2)
    await wait(200)
    await page.mouse.move(stage.x + at.x * k, stage.y + at.y * k)
    await page.waitForSelector('.hover')
    await page.mouse.down()
    await page.mouse.up()
    await page.waitForSelector('.attached')
    // What was attached goes to Claude with the next message: read from what the app keeps of it.
    await page.locator('.pane.focus textarea:visible').first().fill('ここを直して')
    await page.keyboard.press('Enter')
    let note = ''
    await eventually(async () => {
      const lines = readFileSync(join(dir, 'state', 'transcripts', `${agent}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      const sent = lines.findLast((e) => e.ev === 'user' && e.text === 'ここを直して')
      assert.ok(sent?.notes?.length, 'メッセージに選択のメモが付く')
      note = sent.notes.at(-1)
    })
    return note
  }

  // A Vue app in development: the button is drawn by AppButton, used in ChatBox, on the Ask page.
  await send({ ev: 'preview', id: agent, url: URL, width: null })
  await eventually(async () => assert.ok(await inPage('!!document.querySelector("button.app-button")')))
  const vue = await pick('button.app-button')
  console.log(vue.split('\n').map((l) => `    ${l.slice(0, 160)}`).join('\n'))
  assert.match(vue, /→ `src\/components\/AppButton\.vue:6` \(AppButton, in ChatBox < AskView < App\)/, 'ボタンを書いているファイルと行、その上のコンポーネント')
  assert.match(vue, /→ is where the element is written/)
  await shot('picked')

  // A page that names no component: the element as before, and no source made up.
  await send({ ev: 'preview', id: agent, url: `file://${cwd}/plain.html`, width: null })
  await eventually(async () => assert.ok(await inPage('!!document.querySelector("#plain")')))
  const plain = await pick('#plain')
  assert.match(plain, /`#plain` — "Plain"/)
  assert.ok(!plain.includes('→'), 'ページが言わないことは足さない')
}
