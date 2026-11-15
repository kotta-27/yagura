// Where the bridge is found and what runs it, from the repository and as the built yagura.app.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bridgeLaunch } from '../src/main/bundle.ts'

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
