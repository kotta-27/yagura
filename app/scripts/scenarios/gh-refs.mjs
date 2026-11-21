// #123 in an agent's answer: a link; hovered, a card with the pull request's state and title;
// clicked, the page on GitHub. gh is faked in the main process, so no network or sign-in is needed.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

const PRS = {
  22845: { number: 22845, kind: 'pr', state: 'merged', title: '注文ごとに確認メールを送る', url: 'https://github.com/org/app/pull/22845', repo: 'org/app', author: 'kotta', updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
  22866: { number: 22866, kind: 'pr', state: 'draft', title: '設定画面にテーマの選択を足す', url: 'https://github.com/org/app/pull/22866', repo: 'org/app', author: 'tanaka', updatedAt: new Date().toISOString() },
}

export default async ({ page, send, main, wait, assert, shot, cwd, eventually }) => {
  await main(({ ipcMain }, prs) => {
    globalThis.ghAsked = []
    globalThis.opened = []
    ipcMain.removeHandler('gh:ref')
    ipcMain.handle('gh:ref', (_e, folder, n, repo) => {
      globalThis.ghAsked.push(repo ? [folder, n, repo] : [folder, n])
      // A repository the link names: the same number is another pull request there.
      if (repo && prs[n]) return { ...prs[n], repo, title: `${prs[n].title} (${repo})`, url: `https://github.com/${repo}/pull/${n}` }
      return prs[n] ?? { error: `Couldn't read #${n} in org/app (is gh installed and signed in?)` }
    })
    ipcMain.removeAllListeners('open:url')
    ipcMain.on('open:url', (_e, url) => globalThis.opened.push(url))
  }, PRS)
  await wait(500)
  await send({ ev: 'user', text: 'PR の状態は？', notes: [], reviews: [], images: [] })
  await send({ ev: 'text', text: '- **自分**：② 受け付け（#22845「注文ごとに確認メールを…」）\n- **田中さん**：#22866（draft）\n- 閉じる候補 #404\n\n`#22845` はコードなので対象外です。', sub: null })
  await wait(400)

  const links = page.locator('.said-by-agent a.gh-ref')
  assert.deepEqual(await links.allTextContents(), ['#22845', '#22866', '#404'], 'コードの中以外の番号がリンクになる')
  const card = page.locator('#gh-card')
  assert.ok(!(await card.isVisible()))

  // Hovered: the card, under the link, with what gh said about it.
  await links.nth(0).hover()
  await card.waitFor({ state: 'visible', timeout: 3000 })
  await page.waitForFunction(() => document.querySelector('#gh-card .title'))
  assert.match(await card.locator('.title').textContent(), /確認メールを送る/)
  assert.equal((await card.locator('.state').textContent()).trim(), 'Merged')
  assert.match(await card.locator('.where').textContent(), /org\/app #22845/)
  assert.match(await card.locator('.meta').textContent(), /Pull request by kotta · updated 2 days ago/)
  const asked = await main(() => globalThis.ghAsked)
  assert.deepEqual(asked[0], [cwd, 22845], 'エージェントのフォルダで調べる')
  const linkBox = await links.nth(0).boundingBox()
  const cardBox = await card.boundingBox()
  assert.ok(cardBox.y >= linkBox.y + linkBox.height - 1, 'カードはリンクの下に出る')
  await shot('card')

  // Straight on to the next link, without leaving the text: the card follows it.
  await links.nth(1).hover()
  await page.waitForFunction(() => document.querySelector('#gh-card .state')?.textContent.trim() === 'Draft', null, { timeout: 3000 })
  await shot('card-draft')

  // One gh can't read: the card says why.
  await page.mouse.move(5, 5)
  await card.waitFor({ state: 'hidden', timeout: 3000 })
  await links.nth(2).hover()
  await page.waitForFunction(() => /Couldn't read #404/.test(document.querySelector('#gh-card')?.textContent ?? ''), null, { timeout: 3000 })
  // A failure is not kept: looked at again, gh is asked again (signed in meanwhile, say).
  await page.mouse.move(5, 5)
  await card.waitFor({ state: 'hidden', timeout: 3000 })
  await links.nth(2).hover()
  await card.waitFor({ state: 'visible', timeout: 3000 })
  await eventually(async () => assert.equal((await main(() => globalThis.ghAsked)).filter(([, n]) => n === 404).length, 2, '失敗は覚えず聞き直す'))

  // Clicked: GitHub, from what was already read (gh is not asked again).
  const before = (await main(() => globalThis.ghAsked)).length
  await links.nth(0).click()
  await wait(300)
  assert.deepEqual(await main(() => globalThis.opened), ['https://github.com/org/app/pull/22845'], 'クリックで PR を開く')
  assert.equal((await main(() => globalThis.ghAsked)).length, before, '一度読んだものは聞き直さない')
  assert.equal(await page.evaluate(() => location.hash), '', 'ウィンドウ自体は動かない')

  // owner/name#123: the number of another repository, looked up and opened there, not in the folder's.
  await send({ ev: 'text', text: 'widgets 側は acme/widgets#22845 です', sub: null })
  await wait(300)
  const other = page.locator('.said-by-agent a.gh-ref', { hasText: 'widgets#22845' })
  assert.equal(await other.textContent(), 'acme/widgets#22845', 'リポジトリ名ごとリンクになる')
  await page.mouse.move(5, 5)
  await card.waitFor({ state: 'hidden', timeout: 3000 })
  await other.hover()
  await card.waitFor({ state: 'visible', timeout: 3000 })
  await eventually(async () => assert.match(await card.locator('.where').textContent(), /acme\/widgets #22845/))
  assert.deepEqual((await main(() => globalThis.ghAsked)).at(-1), [cwd, 22845, 'acme/widgets'], '書かれたリポジトリで調べる')
  await shot('card-other-repo')
  await other.click()
  await wait(300)
  assert.equal((await main(() => globalThis.opened)).at(-1), 'https://github.com/acme/widgets/pull/22845', '同じ番号でもフォルダのリポジトリの PR は開かない')

  // A page newer than its main process (built and reloaded, not restarted): it says to restart.
  await main(({ ipcMain }) => ipcMain.removeHandler('gh:ref'))
  await send({ ev: 'text', text: 'あと #777 も', sub: null })
  await wait(300)
  await page.mouse.move(5, 5)
  await card.waitFor({ state: 'hidden', timeout: 3000 })
  await page.locator('.said-by-agent a.gh-ref', { hasText: '#777' }).hover()
  await page.waitForFunction(() => /Restart yagura/.test(document.querySelector('#gh-card')?.textContent ?? ''), null, { timeout: 3000 })
}
