// A test's instance (window hidden) stays out of the Dock: checks run several at a time.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'demo', tabs: [['agent']] }], {}, cwd)

export default async ({ main, assert }) => {
  const shown = await main(({ app }) => app.dock?.isVisible() ?? false)
  assert.equal(shown, false, 'テスト用のインスタンスは Dock に出ない')
}
