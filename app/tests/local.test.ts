// This machine's own models: which are offered, and how a session is pointed at one (bridge/src/local.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bareModel, isLocal, modeFor, modelOptions, ollamaModels, ollamaUrl, sameProvider } from '../../bridge/src/local.ts'

test('models that can use tools are offered, by name', () => {
  const list = ollamaModels([
    { name: 'qwen3:30b', size: 18556699186, details: { parameter_size: '30.5B' }, capabilities: ['tools', 'completion'] },
    { name: 'gemma3:12b', size: 8164039732, capabilities: ['completion', 'vision'] },
    { name: 'bge-m3:latest', capabilities: ['embedding'] },
    { name: 'llama3.3:70b', size: 42520413916, details: { parameter_size: '70.6B' }, capabilities: ['completion', 'tools'] },
    { name: 'old', details: {} },
  ])
  assert.deepEqual(list.map((m) => m.value), ['ollama:llama3.3:70b', 'ollama:old', 'ollama:qwen3:30b'])
  assert.equal(list[0].description, '70.6B parameters · 42.5 GB')
})

test('only a local model points its session elsewhere, and the account key stays here', () => {
  assert.deepEqual(modelOptions('opus'), { model: 'opus' })
  assert.deepEqual(modelOptions(undefined), { model: undefined })
  const o = modelOptions('ollama:qwen3:30b')
  assert.equal(o.model, 'qwen3:30b')
  assert.equal(o.env?.ANTHROPIC_API_KEY, '')
  assert.equal(o.env?.CLAUDE_CODE_SUBAGENT_MODEL, 'qwen3:30b')
  assert.ok(o.env?.ANTHROPIC_BASE_URL?.startsWith('http://'))
  assert.ok(o.env?.PATH, 'the rest of the environment goes along')
})

test('a provider is told by the name in front', () => {
  assert.ok(isLocal('ollama:x') && !isLocal('opus') && !isLocal(null) && !isLocal(undefined))
  assert.ok(sameProvider('opus', null) && sameProvider('ollama:a', 'ollama:b') && !sameProvider('ollama:a', undefined))
  assert.equal(bareModel('ollama:hf.co/a/b:Q4'), 'hf.co/a/b:Q4')
  assert.equal(bareModel('opus'), 'opus')
  assert.equal(modeFor('ollama:a', 'auto'), 'default', 'Auto は Claude でしか働かない')
  assert.equal(modeFor('ollama:a', 'plan'), 'plan')
  assert.equal(modeFor(null, 'auto'), 'auto')
})

test('OLLAMA_HOST is read as Ollama reads it', () => {
  for (const [said, url] of [
    [undefined, 'http://127.0.0.1:11434'],
    ['0.0.0.0', 'http://127.0.0.1:11434'],
    ['0.0.0.0:9000', 'http://127.0.0.1:9000'],
    [':9000', 'http://127.0.0.1:9000'],
    ['box.local', 'http://box.local:11434'],
    ['https://box.local', 'https://box.local'],
    ['http://box.local:1234/', 'http://box.local:1234'],
  ] as const) assert.equal(ollamaUrl(said ?? ''), url, String(said))
})
