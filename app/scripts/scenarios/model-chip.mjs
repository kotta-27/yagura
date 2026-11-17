// The model chip under an agent's input says which model Default is: what Default stands for in the
// bridge's list of models, then what the session reports running.
import { workspace as ws } from '../check.mjs'

export const workspace = (cwd) => ws([{ name: 'a', tabs: [['agent']] }], { folded: true }, cwd)

const MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'For complex work and everyday tasks' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: 'Most efficient for simpler tasks' },
]

export default async ({ page, assert, shot, send, wait }) => {
  const chip = page.locator('.foot .chip', { hasText: 'Model' })
  const label = async () => (await chip.innerText()).replace(/\s+/g, ' ').trim()

  // The list every pane gets, before its own session starts.
  await send({ ev: 'models', id: '', list: MODELS })
  await wait(200)
  assert.equal(await label(), 'Model Default (Opus 5.5)', 'Default が今どのモデルかが付く')
  const box = await page.locator('.foot').boundingBox()
  await shot('chip', box ? { x: box.x, y: box.y - 4, width: Math.min(box.width, 700), height: box.height + 8 } : undefined)

  // Picking another model names only that one.
  await chip.click()
  await page.locator('.menu .item', { hasText: 'Sonnet 5.5' }).click()
  await wait(200)
  assert.equal(await label(), 'Model Sonnet 5.5')
}
