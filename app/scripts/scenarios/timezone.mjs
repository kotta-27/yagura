// Started from Claude Code's shell (an agent ran yagura-app; its sandbox sets TZ=UTC), the app still
// shows times in the Mac's own zone: the usage limit's reset time, above all. Run from such a shell,
// this is that case; run from a terminal with a TZ of its own, that TZ is kept.
import { readlinkSync } from 'node:fs'

export default async ({ page, main, assert }) => {
  const mac = readlinkSync('/etc/localtime').split('/zoneinfo/')[1]
  const expected = process.env.TZ && !process.env.CLAUDECODE ? process.env.TZ : mac
  console.log(`    started with TZ=${process.env.TZ ?? '(none)'}${process.env.CLAUDECODE ? ' from Claude Code' : ''}; the Mac is in ${mac}`)
  assert.equal(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone), expected, '画面の時刻')
  assert.equal(await main(() => Intl.DateTimeFormat().resolvedOptions().timeZone), expected, 'main の時刻')
  if (process.env.CLAUDECODE) assert.equal(await main(() => process.env.TZ ?? null), null, 'エージェントやターミナルにも UTC を渡さない')
}
