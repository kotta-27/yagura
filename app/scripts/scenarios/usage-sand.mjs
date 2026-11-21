// The usage card in the Sand look at 59, 60, 84 and 85%: plain, then the warning colour (amber), then red —
// the warning and the red told apart at a glance. Pictures only: run by name.
import { workspace as ws } from '../check.mjs'

export const manual = true
export const config = { theme: 'sand' }
export const workspace = (cwd) => ws([{ name: 'yagura', tabs: [['agent']] }], {}, cwd)

export default async ({ page, send, wait, shot }) => {
  for (const pct of [59, 60, 84, 85]) {
    await send({ ev: 'usage', items: [{ label: 'Current session', pct, resets: '10:40pm (Asia/Tokyo)' }, { label: 'Current week (all models)', pct: 59, resets: 'Nov 20 at 1:59pm (Asia/Tokyo)' }] })
    await wait(300)
    await shot(`sand-${pct}`, await page.locator('.session').first().boundingBox())
  }
}
