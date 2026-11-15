// Where the bridge is found and what runs it, from the repository and as the built yagura.app.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bridgeLaunch, bridgeStopped } from '../src/main/bundle.ts'

const repo = { packaged: false, appPath: '/r/app', resourcesPath: '/e/Resources', execPath: '/e/Electron', env: {} }
const built = { packaged: true, appPath: '/y/Resources/app.asar', resourcesPath: '/y/Resources', execPath: '/y/MacOS/yagura', env: {} }

test('from the repository, the node on PATH runs the bridge beside the app', () => {
  assert.deepEqual(bridgeLaunch(repo), { command: 'node', args: ['/r/app/../bridge/src/main.ts'], env: {} })
})

test('built, the app runs its own copy of the bridge as Node', () => {
  assert.deepEqual(bridgeLaunch(built), {
    command: '/y/MacOS/yagura',
    args: ['/y/Resources/bridge/src/main.ts'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  })
})

test('YAGURA_BRIDGE and YAGURA_NODE win either way', () => {
  const env = { YAGURA_BRIDGE: '/x/main.ts', YAGURA_NODE: '/x/node' }
  assert.deepEqual(bridgeLaunch({ ...built, env }), { command: '/x/node', args: ['/x/main.ts'], env: {} })
  assert.deepEqual(bridgeLaunch({ ...repo, env }), { command: '/x/node', args: ['/x/main.ts'], env: {} })
  assert.deepEqual(bridgeLaunch({ ...built, env: { YAGURA_BRIDGE: '/x/main.ts' } }).args, ['/x/main.ts'])
})

test('a bridge that stops says why: a missing package, else its last error', () => {
  const missing = ["node:internal/modules/esm/resolve:873", "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@anthropic-ai/claude-agent-sdk' imported from /r/bridge/src/main.ts"]
  assert.equal(bridgeStopped(missing, 1, null), "The bridge couldn't load @anthropic-ai/claude-agent-sdk. Run npm install in bridge/ and restart yagura")
  assert.equal(bridgeStopped(['at x', 'TypeError: boom', '    at y'], 1, null), 'The bridge exited (code 1): TypeError: boom. Restart yagura to start it again')
  assert.equal(bridgeStopped([], null, 'SIGKILL'), 'The bridge was stopped (SIGKILL). Restart yagura to start it again')
})
