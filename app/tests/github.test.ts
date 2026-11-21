// Looking up #123 on GitHub for an agent's folder, with the commands faked.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRemote, RefLookup, repoOf, toInfo } from '../src/main/github.ts'
import type { Run } from '../src/main/github.ts'

test('remotes in every usual form', () => {
  assert.deepEqual(parseRemote('git@github.com:kotta-27/yagura.git'), { host: 'github.com', repo: 'kotta-27/yagura', ssh: true })
  assert.deepEqual(parseRemote('https://github.com/kotta-27/yagura'), { host: 'github.com', repo: 'kotta-27/yagura', ssh: false })
  assert.deepEqual(parseRemote('https://user@GitHub.com/a/b.git/'), { host: 'github.com', repo: 'a/b', ssh: false })
  assert.deepEqual(parseRemote('ssh://git@ghe.example.com/team/app.git'), { host: 'ghe.example.com', repo: 'team/app', ssh: true })
  assert.deepEqual(parseRemote('ssh://git@github.com:22/o/r.git'), { host: 'github.com', repo: 'o/r', ssh: true }, 'ポートつき')
  assert.deepEqual(parseRemote('git@github-work:o/r.git'), { host: 'github-work', repo: 'o/r', ssh: true }, '~/.ssh/config の別名（後で解決する）')
  assert.equal(parseRemote('/Users/me/repo'), null)
  assert.equal(parseRemote(''), null)
})

test('nothing from a remote passes for a path or an option', () => {
  assert.equal(parseRemote('https://evil.example/../..'), null)
  assert.equal(parseRemote('https://evil.example/a/b/c'), null)
  assert.equal(parseRemote('git@-oProxyCommand=x:o/r.git'), null)
  assert.equal(parseRemote('https://host/o/r%2F..'), null)
})

/** A fake of gh and git: answers by the command line, and records what was asked. */
function fake(answers: Record<string, string | { fail: string }>) {
  const asked: string[] = []
  const run: Run = async (cmd, args) => {
    const line = [cmd, ...args].join(' ')
    asked.push(line)
    const a = answers[line]
    if (a === undefined) return { ok: false, out: '' }
    return typeof a === 'string' ? { ok: true, out: a } : { ok: false, out: a.fail }
  }
  return { run, asked }
}

test('the repository: gh default first, then upstream, then origin', async () => {
  assert.deepEqual(await repoOf('/w', fake({ 'gh repo set-default --view': 'org/app', 'git remote get-url origin': 'git@github.com:me/app.git' }).run), { host: 'github.com', repo: 'org/app' })
  assert.deepEqual(
    await repoOf('/w', fake({ 'gh repo set-default --view': 'ghe.example.com/org/app', 'gh auth status --hostname ghe.example.com': '' }).run),
    { host: 'ghe.example.com', repo: 'org/app' },
  )
  assert.deepEqual(
    await repoOf('/w', fake({ 'git remote get-url upstream': 'https://github.com/org/app.git', 'git remote get-url origin': 'git@github.com:me/app.git' }).run),
    { host: 'github.com', repo: 'org/app' },
    'フォークでは元のリポジトリの番号',
  )
  assert.deepEqual(await repoOf('/w', fake({ 'git remote get-url origin': 'git@github.com:me/app.git' }).run), { host: 'github.com', repo: 'me/app' })
  assert.equal(await repoOf('/w', fake({}).run), null)
})

test('a host other than GitHub only if gh is signed in to it there, without tokens from the environment', async () => {
  const seen: (Record<string, string | undefined> | undefined)[] = []
  const run: Run = async (cmd, args, _cwd, env) => {
    const line = [cmd, ...args].join(' ')
    if (line === 'git remote get-url origin') return { ok: true, out: 'https://code.example.com/o/r.git' }
    if (line.startsWith('gh auth status')) seen.push(env)
    return { ok: false, out: '' }
  }
  assert.equal(await repoOf('/w', run), null, 'gh が知らないホストには聞きに行かない')
  assert.deepEqual(seen, [{ GH_ENTERPRISE_TOKEN: undefined, GITHUB_ENTERPRISE_TOKEN: undefined }])
})

test('an ssh alias (Host github-work in ~/.ssh/config) is the host it stands for', async () => {
  const f = fake({ 'git remote get-url origin': 'git@github-work:o/r.git', 'ssh -G -- github-work': 'user git\nhostname github.com\nport 22' })
  assert.deepEqual(await repoOf('/w', f.run), { host: 'github.com', repo: 'o/r' })
  assert.deepEqual(await repoOf('/w', fake({ 'git remote get-url origin': 'https://github.com/o/r' }).run), { host: 'github.com', repo: 'o/r' })
  const plain = fake({ 'git remote get-url origin': 'git@github.com:o/r.git' })
  await repoOf('/w', plain.run)
  assert.ok(!plain.asked.some((l) => l.startsWith('ssh')), 'github.com そのものなら ssh に聞かない')
})

const issue = (o: Record<string, unknown> = {}) => ({ number: 7, title: 'Fix it', state: 'open', html_url: 'https://github.com/me/app/pull/7', user: { login: 'kotta' }, updated_at: '2026-11-16T00:00:00Z', ...o })

test('the state a card shows', () => {
  assert.equal(toInfo(issue({ pull_request: {} }), 'me/app').state, 'open')
  assert.equal(toInfo(issue({ pull_request: {}, draft: true }), 'me/app').state, 'draft')
  assert.equal(toInfo(issue({ pull_request: { merged_at: '2026-11-16' }, state: 'closed' }), 'me/app').state, 'merged')
  assert.equal(toInfo(issue({ pull_request: { merged_at: null }, state: 'closed' }), 'me/app').state, 'closed')
  assert.equal(toInfo(issue(), 'me/app').kind, 'issue')
  assert.deepEqual(toInfo(issue({ pull_request: {} }), 'me/app'), {
    number: 7, kind: 'pr', state: 'open', title: 'Fix it', url: 'https://github.com/me/app/pull/7', repo: 'me/app', author: 'kotta', updatedAt: '2026-11-16T00:00:00Z',
  })
})

test('a lookup asks gh once, and again after a while', async () => {
  let now = 0
  const f = fake({ 'git remote get-url origin': 'git@github.com:me/app.git', 'gh api --hostname github.com repos/me/app/issues/7': JSON.stringify(issue({ pull_request: {} })) })
  const refs = new RefLookup(f.run, () => now)
  const a = await refs.get('/w', 7)
  assert.equal('error' in a ? a.error : a.title, 'Fix it')
  const remotes = () => f.asked.filter((l) => l.startsWith('git remote')).length
  const firstRemotes = remotes()
  await refs.get('/w', 7)
  assert.equal(f.asked.filter((l) => l.startsWith('gh api')).length, 1, '二度目は覚えている')
  now = 121_000
  await refs.get('/w', 7)
  assert.equal(f.asked.filter((l) => l.startsWith('gh api')).length, 2, 'しばらくすると読み直す（状態が変わるので）')
  assert.equal(remotes(), firstRemotes, 'リポジトリはフォルダごとに一度だけ調べる')
})

test('failures say why, and are tried again sooner', async () => {
  let now = 0
  const none = new RefLookup(fake({}).run, () => now)
  assert.deepEqual(await none.get('/w', 7), { error: 'No GitHub repository for this folder' })
  const f = fake({ 'git remote get-url origin': 'git@github.com:me/app.git' })
  const refs = new RefLookup(f.run, () => now)
  assert.deepEqual(await refs.get('/w', 7), { error: "Couldn't read #7 in me/app (is gh installed and signed in?)" })
  now = 21_000
  await refs.get('/w', 7)
  assert.equal(f.asked.filter((l) => l.startsWith('gh api')).length, 2)
  assert.deepEqual(await refs.get('/w', 0), { error: 'Not an issue number' })
  const missing = new RefLookup(fake({
    'git remote get-url origin': 'git@github.com:me/app.git',
    'gh api --hostname github.com repos/me/app/issues/9': { fail: '{"message":"Not Found","status":"404"}' },
    'gh api --hostname github.com repos/me/app/issues/8': { fail: '{"message":"Bad credentials","status":"401"}' },
  }).run)
  assert.deepEqual(await missing.get('/w', 9), { error: 'No issue or pull request #9 in me/app' }, '無い番号は gh のせいにしない')
  assert.deepEqual(await missing.get('/w', 8), { error: "Couldn't read #8 in me/app: Bad credentials" })
})

test('issues turned off: the number is read as a pull request', async () => {
  const pull = { number: 5, title: 'Pull', state: 'closed', merged_at: '2026-11-16', draft: false, html_url: 'https://github.com/me/app/pull/5', user: { login: 'k' }, updated_at: '' }
  const refs = new RefLookup(fake({
    'git remote get-url origin': 'git@github.com:me/app.git',
    'gh api --hostname github.com repos/me/app/issues/5': { fail: '{"message":"Issues are disabled for this repo","status":"410"}' },
    'gh api --hostname github.com repos/me/app/pulls/5': JSON.stringify(pull),
  }).run)
  const r = await refs.get('/w', 5)
  assert.ok(!('error' in r))
  assert.deepEqual([r.kind, r.state, r.title], ['pr', 'merged', 'Pull'])
})

test('only a page of the repository\'s own host is opened, whatever the answer says', async () => {
  const refs = new RefLookup(fake({
    'git remote get-url origin': 'git@github.com:me/app.git',
    'gh api --hostname github.com repos/me/app/issues/7': JSON.stringify(issue({ html_url: 'file:///etc/passwd' })),
  }).run)
  assert.deepEqual(await refs.get('/w', 7), { error: "Couldn't read #7 in me/app: unexpected link" })
  assert.deepEqual(await refs.get('/w', 1.5), { error: 'Not an issue number' })
})

test('a number of a repository the link names is read there, on the folder\'s host', async () => {
  const f = fake({
    'git remote get-url origin': 'git@github.com:me/app.git',
    'gh api --hostname github.com repos/org/other/issues/7': JSON.stringify(issue({ html_url: 'https://github.com/org/other/issues/7' })),
  })
  const refs = new RefLookup(f.run)
  const r = await refs.get('/w', 7, 'org/other')
  assert.deepEqual('error' in r ? r.error : [r.repo, r.url], ['org/other', 'https://github.com/org/other/issues/7'])
  assert.deepEqual(await refs.get('/w', 7), { error: "Couldn't read #7 in me/app (is gh installed and signed in?)" }, '名前のない #7 はフォルダのリポジトリのまま（覚えた答えと混ざらない）')
  // On a GitHub Enterprise folder, the named repository is on that host.
  const ghe = fake({ 'gh repo set-default --view': 'ghe.example.com/org/app', 'gh auth status --hostname ghe.example.com': '', 'gh api --hostname ghe.example.com repos/org/lib/issues/3': JSON.stringify(issue({ number: 3, html_url: 'https://ghe.example.com/org/lib/issues/3' })) })
  const onGhe = await new RefLookup(ghe.run).get('/w', 3, 'org/lib')
  assert.equal('error' in onGhe ? onGhe.error : onGhe.url, 'https://ghe.example.com/org/lib/issues/3')
  // A folder that is no repository: GitHub.
  const none = fake({ 'gh api --hostname github.com repos/org/other/issues/7': JSON.stringify(issue({ html_url: 'https://github.com/org/other/issues/7' })) })
  const outside = await new RefLookup(none.run).get('/tmp', 7, 'org/other')
  assert.equal('error' in outside ? outside.error : outside.repo, 'org/other')
  // Nothing that is not owner/name gets to gh.
  assert.deepEqual(await refs.get('/w', 7, '../../etc'), { error: 'Not a repository' })
  assert.deepEqual(await refs.get('/w', 7, '--hostname=x/y z'), { error: 'Not a repository' })
  assert.ok(!f.asked.some((l) => l.includes('etc') || l.includes('--hostname=x')))
})
