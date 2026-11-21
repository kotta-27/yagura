// How the code reads in Changes: a realistic diff (several hunks, context, a new file), side by side and unified.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace as ws } from '../check.mjs'

const BEFORE = `import { ref, computed } from 'vue'
import { fetchItems } from './api'

export function useCart() {
  const items = ref([])
  const loading = ref(false)

  async function load() {
    loading.value = true
    items.value = await fetchItems()
    loading.value = false
  }

  const total = computed(() => items.value.reduce((sum, it) => sum + it.price, 0))

  function add(item) {
    items.value.push(item)
  }

  function remove(id) {
    items.value = items.value.filter((it) => it.id !== id)
  }

  function clear() {
    items.value = []
  }

  return { items, loading, load, total, add, remove, clear }
}
`
const AFTER = `import { ref, computed } from 'vue'
import { fetchItems, saveCart } from './api'

export function useCart() {
  const items = ref([])
  const loading = ref(false)
  const error = ref(null)

  async function load() {
    loading.value = true
    try {
      items.value = await fetchItems()
    } catch (e) {
      error.value = e.message
    } finally {
      loading.value = false
    }
  }

  const total = computed(() => items.value.reduce((sum, it) => sum + it.price * it.quantity, 0))

  function add(item) {
    items.value.push(item)
  }

  function remove(id) {
    items.value = items.value.filter((it) => it.id !== id)
  }

  async function clear() {
    items.value = []
    await saveCart([])
  }

  return { items, loading, error, load, total, add, remove, clear }
}
`
export const files = { 'src/cart.js': BEFORE, 'README.md': '# Shop\n' }

export const workspace = (cwd) => {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'first')
  writeFileSync(join(cwd, 'src/cart.js'), AFTER)
  writeFileSync(join(cwd, 'src/format.js'), "export const yen = (n) => `¥${n.toLocaleString()}`\n")
  return ws([{ name: 'shop', tabs: [['diff'], ['agent', 'diff']] }], {}, cwd)
}

export default async ({ page, menu, wait, shot, assert }) => {
  await page.locator('.pane:visible .diff .file').first().waitFor()
  await wait(400)
  const bars = await page.locator('.pane:visible .diff .file').first().locator('.range .gap').allTextContents()
  assert.deepEqual(bars, ['Line 1', '⋯ 3 unchanged lines'], 'hunk の間で省いた行数を出す')
  // Deleted lines keep the text's colour (not red on red).
  const [delColor, ctxColor] = await Promise.all(['.cell.del', '.cell.ctx'].map((sel) => page.locator(`.pane:visible ${sel}`).first().evaluate((el) => getComputedStyle(el).color)))
  assert.equal(delColor, ctxColor, '削除行の文字は普通の色')
  // A wrapped line's rest hangs deeper than where the line starts.
  const hang = await page.locator('.pane:visible .cell.del .code', { hasText: 'const total' }).evaluate((el) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    const lines = [...r.getClientRects()]
    return lines.length > 1 ? lines.at(-1).left - lines[0].left : null
  })
  assert.ok(hang > 0, `折り返しの続きが字下げされる (${hang})`)
  await page.locator('.pane:visible .cell .code span[style*="--shiki-token-keyword"]').first().waitFor()
  await shot('side-by-side')
  // Code takes the colours of the theme on: a light one too.
  const keyword = () => page.locator('.pane:visible .cell.ctx .code span', { hasText: 'import' }).first().evaluate((el) => getComputedStyle(el).color)
  const dark = await keyword()
  await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
  await page.locator('dialog .themes label', { hasText: 'Paper' }).click()
  await page.keyboard.press('Escape')
  await wait(300)
  assert.notEqual(await keyword(), dark, 'テーマを変えるとコードの色も変わる')
  await shot('light')
  await page.locator('.sidebar .full footer button', { hasText: 'Settings' }).click()
  await page.locator('dialog .themes label', { hasText: 'Night' }).click()
  await page.keyboard.press('Escape')
  await wait(300)
  await menu('tab', 1)
  await page.locator('.pane:visible .diff .file').first().waitFor()
  await wait(400)
  await shot('unified')
}
