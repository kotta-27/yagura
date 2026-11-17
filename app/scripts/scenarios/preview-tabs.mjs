// Several pages in one preview, as tabs: a new tab, switching (a page behind keeps its state),
// the agent's tools acting on the page in front, and closing back down to one.
import { workspace as ws } from '../check.mjs'

const page = (name) => `<!doctype html><title>${name}</title><h1>Page ${name}</h1><p id="out">Not yet</p>
<button id="count">Count ${name}</button>
<script>let n = 0; count.onclick = () => (out.textContent = 'Clicked ${name} ' + ++n)</script>`

export const files = { 'a.html': page('A'), 'b.html': page('B'), 'c.html': page('C') }

export const workspace = (cwd) => {
  const w = ws([{ name: 'demo', tabs: [['agent', 'web']] }], {}, cwd)
  for (const p of Object.values(w.panes)) if (p.type === 'web') p.url = `file://${cwd}/a.html`
  return w
}

export default async ({ ws: w, page: win, send, main, wait, assert, cwd, shot, saved, eventually }) => {
  const agent = Object.values(w.panes).find((p) => p.type === 'agent').id
  const web = Object.values(w.panes).find((p) => p.type === 'web').id
  let seq = 0
  const act = async (req) => {
    const reqId = `t${++seq}`
    await send({ ev: 'browser', id: agent, reqId, ...req })
    for (let i = 0; i < 150; i++) {
      const r = await main((_, x) => globalThis.yaguraBrowserReplies.find((y) => y.reqId === x), reqId)
      if (r) return r
      await wait(100)
    }
    throw new Error(`no answer to ${JSON.stringify(req)}`)
  }
  const refOf = (text, label) => Number(new RegExp(`\\[(\\d+)\\] [^\\n]*"${label}"`).exec(text)?.[1])
  const tabs = win.locator('.web .page')
  const address = win.locator('.web .address')
  await wait(1500)

  assert.equal(await win.locator('.web .pages').count(), 0, '1 ページだけのときはタブの列を出さない')

  // The agent clicks something in A, so we can tell later that A was kept as it was.
  let snap = await act({ action: 'snapshot' })
  assert.match(snap.text, /Title: A/)
  const clicked = await act({ action: 'click', ref: refOf(snap.text, 'Count A') })
  assert.match(clicked.text, /Clicked A 1/)

  await win.locator('.web .new-page').click()
  await wait(300)
  assert.equal(await tabs.count(), 2, '新しいタブが増える')
  assert.equal(await win.locator('.web webview').count(), 2, 'ページごとに webview がある')
  assert.match(await tabs.nth(1).getAttribute('class'), /\bon\b/, '新しいタブが前に出る')
  assert.equal(await address.inputValue(), '', '新しいタブのアドレスは空')
  assert.ok(await address.evaluate((el) => el === document.activeElement), 'アドレス欄にカーソルが行く')
  assert.ok(await win.locator('.web .blank').isVisible(), '空のタブには案内が出る')

  await address.fill(`${cwd}/b.html`)
  await address.press('Enter')
  await eventually(async () => assert.equal((await tabs.nth(1).textContent()).trim(), 'B'))
  snap = await act({ action: 'snapshot' })
  assert.match(snap.text, /Title: B/, 'エージェントは前のタブのページを操作する')
  await shot('two-tabs')

  // Back to A: as it was left (not loaded again), and the agent is on it again.
  await tabs.nth(0).click()
  await wait(300)
  assert.equal(await address.inputValue(), `file://${cwd}/a.html`)
  snap = await act({ action: 'snapshot' })
  assert.match(snap.text, /Title: A/)
  assert.match(snap.text, /Clicked A 1/, '後ろにあったページは状態を保つ')

  // An agent showing a page uses the tab in front, not a new one.
  await send({ ev: 'preview', id: agent, url: `file://${cwd}/c.html` })
  await eventually(async () => assert.equal((await tabs.nth(0).textContent()).trim(), 'C'))
  assert.equal(await tabs.count(), 2)

  const kept = await saved()
  assert.deepEqual(kept.panes[web].pages.map((p) => p.url), [`file://${cwd}/c.html`, `file://${cwd}/b.html`], 'タブは保存される')
  assert.equal(kept.panes[web].url, `file://${cwd}/c.html`, 'ペインの URL は前のタブのもの')

  // Closing the one in front shows its neighbour; down to one, the row goes away.
  await tabs.nth(0).hover()
  await tabs.nth(0).locator('.page-close').click()
  await wait(300)
  assert.equal(await win.locator('.web .pages').count(), 0)
  assert.equal(await win.locator('.web webview').count(), 1)
  assert.equal(await address.inputValue(), `file://${cwd}/b.html`)
  snap = await act({ action: 'snapshot' })
  assert.match(snap.text, /Title: B/)
  await shot('one-tab')
}
