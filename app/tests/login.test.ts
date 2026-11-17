// What the app takes from the login shell: PATH, and the time zone when an agent started it.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseLogin, timeZoneFor } from '../src/main/login.ts'

test('the probe read back, after whatever the profile printed itself', () => {
  assert.deepEqual(parseLogin('Welcome!\n__PATH__/opt/homebrew/bin:/usr/bin\n__TZ__\n'), { path: '/opt/homebrew/bin:/usr/bin', tz: null })
  assert.deepEqual(parseLogin('__PATH__/usr/bin\n__TZ__=Asia/Tokyo\n'), { path: '/usr/bin', tz: 'Asia/Tokyo' })
  assert.deepEqual(parseLogin('__PATH__/usr/bin\n__TZ__=\n'), { path: '/usr/bin', tz: '' }, '空で設定されているのと未設定は別')
  assert.deepEqual(parseLogin('zsh: something broke'), { path: undefined, tz: undefined })
})

test('started by an agent (Claude Code sets TZ=UTC): the login shell\'s zone, or none', () => {
  assert.equal(timeZoneFor({ CLAUDECODE: '1', TZ: 'UTC' }, null), null, 'プロファイルに無ければ外す（Mac の設定になる）')
  assert.equal(timeZoneFor({ CLAUDECODE: '1', TZ: 'UTC' }, 'Asia/Tokyo'), 'Asia/Tokyo')
  assert.equal(timeZoneFor({ CLAUDECODE: '1' }, 'Europe/Paris'), 'Europe/Paris')
  assert.equal(timeZoneFor({ CLAUDECODE: '1', TZ: 'Asia/Tokyo' }, 'Asia/Tokyo'), undefined, '同じなら触らない')
  assert.equal(timeZoneFor({ CLAUDECODE: '1' }, null), undefined)
})

test('started from a terminal, a TZ given is the user\'s; and nothing changes when the shell could not be asked', () => {
  assert.equal(timeZoneFor({ TZ: 'UTC' }, null), undefined)
  assert.equal(timeZoneFor({ CLAUDECODE: '1', TZ: 'UTC' }, undefined), undefined)
})
