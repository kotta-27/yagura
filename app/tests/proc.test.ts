// Starting other programs: the environment they get, and how a run is reported.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { childEnvOf, run } from '../src/main/proc.ts'

test('a child gets the user\'s environment, not the host program\'s', () => {
  const env = childEnvOf(
    { HOME: '/Users/me', LANG: 'ja_JP.UTF-8', PATH: '/usr/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ELECTRON_RUN_AS_NODE: '1', HERDR_ENV: '1', TMUX: '/tmp/t', TERM_PROGRAM: 'herdr', GONE: undefined },
    '/opt/homebrew/bin:/usr/bin',
  )
  assert.deepEqual(env, { HOME: '/Users/me', LANG: 'ja_JP.UTF-8', PATH: '/opt/homebrew/bin:/usr/bin' })
})

test('a child is not told the folder yagura was started for: yagura-app run in its shell opens the shell\'s folder', () => {
  const env = childEnvOf({ HOME: '/h', YAGURA_CWD: '/work/other', INIT_CWD: '/work/other', YAGURA_STATE_DIR: '/s' }, '/bin')
  assert.deepEqual(env, { HOME: '/h', PATH: '/bin', YAGURA_STATE_DIR: '/s' })
})

test('extra variables are added last; one set to undefined is taken away', () => {
  const env = childEnvOf({ HOME: '/h', GH_ENTERPRISE_TOKEN: 'secret' }, '/bin', { TERM: 'dumb', GH_ENTERPRISE_TOKEN: undefined, TERM_PROGRAM: 'yagura' })
  assert.deepEqual(env, { HOME: '/h', PATH: '/bin', TERM: 'dumb', TERM_PROGRAM: 'yagura' }, 'yagura 自身が渡すものは消さない')
})

const env = childEnvOf(process.env, process.env.PATH ?? '/usr/bin:/bin')

test('a run reports its exit code and what it printed, as printed', async () => {
  assert.deepEqual(await run('sh', ['-c', 'printf "a b\\n"'], { env }), { ok: true, code: 0, out: 'a b\n' })
  assert.deepEqual(await run('sh', ['-c', 'echo out; exit 3'], { env }), { ok: false, code: 3, out: 'out\n' })
  assert.deepEqual(await run('sh', ['-c', 'echo differ; exit 1'], { env, okCodes: [0, 1] }), { ok: true, code: 1, out: 'differ\n' }, 'git diff の「差分あり」')
})

test('arguments are passed as they are, never read by a shell', async () => {
  const r = await run('printf', ['%s', '$(echo no); rm -rf /'], { env })
  assert.equal(r.out, '$(echo no); rm -rf /')
})

test('a program that is not there, or is stopped for taking too long, has no exit code', async () => {
  assert.deepEqual(await run('/nonexistent/program', [], { env }), { ok: false, code: null, out: '' })
  const slow = await run('sh', ['-c', 'sleep 5'], { env, timeout: 100 })
  assert.equal(slow.ok, false)
  assert.equal(slow.code, null)
})

test('it runs in the folder given', async () => {
  assert.equal((await run('pwd', [], { env, cwd: '/' })).out.trim(), '/')
})
