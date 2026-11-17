// `!command` in an agent's input runs in the agent's folder instead of going to Claude: its output shows in the
// conversation as it comes, Esc stops it, and it is kept with the conversation.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)
export const files = { 'notes.txt': 'first line\n' }

export default async ({ page, assert, wait, dir, cwd, ws: w, shot }) => {
  const id = Object.values(w.panes).find((p) => p.type === 'agent').id
  const input = page.locator('.row textarea').first()
  const lastRun = () => page.locator('.shell').last()
  // As pasted: `!command` whole.
  const run = async (command) => {
    await input.fill(command)
    await input.press('Enter')
  }

  // Typed with ! in front, the ! becomes the input's mark and the whole box says it is a command.
  const composer = page.locator('.composer').first()
  const shellMode = () => composer.evaluate((el) => el.classList.contains('shellmode'))
  await input.click()
  await input.pressSequentially('!')
  assert.equal(await input.inputValue(), '', '! は入力欄に残らない')
  assert.ok(await shellMode(), 'シェルモードになる')
  assert.equal(await page.locator('.row .mark').first().innerText(), '!', '印が ! に変わる')
  assert.match(await page.locator('.foot .hint').first().innerText(), /Enter run/, 'ヒントも run になる')
  const look = await composer.evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.screenshot({ path: join(dir, 'shell-mode.png'), clip: await composer.boundingBox() })
  // Backspace in the empty input goes back to a message, and ! again comes back.
  await input.press('Backspace')
  assert.ok(!(await shellMode()), 'Backspace で戻る')
  assert.notEqual(await composer.evaluate((el) => getComputedStyle(el).backgroundColor), look, '背景が元に戻る')
  await input.pressSequentially('!/bin/echo')
  assert.equal(await input.inputValue(), '/bin/echo')
  await wait(200)
  assert.equal(await page.locator('.composer .menu').count(), 0, 'パスでコマンド補完は出ない')
  await input.fill('')
  await input.pressSequentially('ls')
  assert.equal(await page.locator('.row button.primary').first().getAttribute('title'), 'Run (Enter)')
  await input.press('Enter')
  await page.waitForSelector('.shell .out')
  assert.match(await lastRun().locator('.out').innerText(), /notes\.txt/, 'エージェントのフォルダで動く')
  assert.equal(await input.inputValue(), '', '実行したら入力は空になる')
  assert.equal(await page.locator('.row .mark').first().innerText(), '›', '印は元に戻る')
  assert.ok(!(await shellMode()), '実行したら通常のメッセージに戻る')
  assert.equal(await page.locator('.user').count(), 1, 'Claude には送らない（会話は元の 1 件のまま）')

  await run('!pwd && printf "日本語の出力\\n" && cat notes.txt')
  await page.waitForFunction(() => document.querySelectorAll('.shell').length === 2 && !document.querySelector('.shell:last-of-type .spinner'))
  await wait(300)
  const out = await lastRun().locator('.out').innerText()
  assert.match(out, new RegExp(`${cwd.replace(/[/.]/g, '\\$&')}\\n日本語の出力\\nfirst line`))
  assert.match(await lastRun().locator('.how').innerText(), /^Done/)

  await run('!echo broken >&2; exit 3')
  await page.waitForFunction(() => /Exit 3/.test([...document.querySelectorAll('.shell .how')].at(-1)?.textContent ?? ''))
  assert.match(await lastRun().locator('.out').innerText(), /broken/, 'エラー出力も出る')
  assert.ok(await lastRun().evaluate((el) => el.classList.contains('err')))

  // Something that does not end: shown as running, and Esc stops it (and what it started).
  await run('!echo started; sleep 30')
  await page.waitForFunction(() => /started/.test([...document.querySelectorAll('.shell .out')].at(-1)?.textContent ?? ''))
  assert.match(await lastRun().locator('.how').innerText(), /Running/)
  await shot('running')
  await input.press('Escape')
  await page.waitForFunction(() => /Stopped/.test([...document.querySelectorAll('.shell .how')].at(-1)?.textContent ?? ''), null, { timeout: 5000 })

  // With the conversation scrolled to its end, a command's output (and its end) stays in view as it comes,
  // even when it arrives after the row is shown. The conversation is made longer than the pane first.
  for (let i = 0; i < 4; i++) {
    await run('!seq 1 40')
    await page.waitForFunction((n) => document.querySelectorAll('.shell').length === n && !document.querySelector('.shell .spinner'), 5 + i)
  }
  assert.ok(await page.locator('.scroll').first().evaluate((el) => el.scrollHeight > el.clientHeight + 300), '会話がペインより長い')
  await run('!sleep 0.3; for i in $(seq 1 60); do echo line $i; done')
  await page.waitForFunction(() => /line 60/.test([...document.querySelectorAll('.shell .out')].at(-1)?.textContent ?? ''))
  await wait(400)
  const gap = await page.locator('.scroll').first().evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
  assert.ok(gap < 4, `出力の最後まで見えている（下に ${Math.round(gap)}px 残り）`)

  // Kept with the conversation, finished runs and all.
  await wait(300)
  const kept = readFileSync(join(dir, 'state', 'transcripts', `${id}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const done = kept.filter((e) => e.ev === 'shell_done')
  assert.equal(done.length, 9, '9 回とも記録される')
  assert.deepEqual(done.map((e) => e.code), [0, 0, 3, null, 0, 0, 0, 0, 0])
  assert.ok(!kept.some((e) => e.ev === 'shell_output'), '途中の出力は記録しない（終わったときの全体だけ）')
  await shot('done')
}
