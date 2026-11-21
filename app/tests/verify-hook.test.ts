// The hook that keeps an agent from ending its turn before it has checked what it changed (.claude/hooks/verify.ts).
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkRun, fromRoot, lastReply, note, pending, restartFiles, stopReason } from '../../.claude/hooks/verify.ts'

const ROOT = '/repo'
const edit = (file: string) => ({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } })
const bash = (command: string, cwd = ROOT) => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, cwd })

test('the checks a shell command runs', () => {
  assert.deepEqual(checkRun('cd app && npm test'), ['test'])
  assert.deepEqual(checkRun('npm test', '/repo/app'), ['test'])
  assert.deepEqual(checkRun('node --no-warnings --test tests/*.test.ts'), ['test'])
  assert.deepEqual(checkRun('cd app && npm run typecheck'), ['typecheck'])
  assert.deepEqual(checkRun('npx tsc -p tsconfig.json', '/repo/app'), ['typecheck'])
  assert.deepEqual(checkRun('cd app && npm run check -- tabs spaces'), ['check'])
  assert.deepEqual(checkRun('cd bridge && npx tsc'), ['bridge-tsc'])
  assert.deepEqual(checkRun('npx tsc', '/repo/bridge'), ['bridge-tsc'])
  assert.deepEqual(checkRun('cd app && npm test && npm run typecheck'), ['test', 'typecheck'])
  assert.deepEqual(
    checkRun('npm test 2>&1 | grep pass; npm run typecheck; (cd ../bridge && npx tsc && echo ok)', '/repo/app'),
    ['test', 'typecheck', 'bridge-tsc'],
    '1 つのコマンドに app と bridge の確認が並んでいても、それぞれ数える',
  )
  assert.deepEqual(checkRun('cd /repo/bridge && npm test'), [], 'bridge には npm test がない')
  assert.deepEqual(checkRun('git status'), [])
  assert.deepEqual(checkRun('grep -n "npm test" CLAUDE.md'), ['test'], 'それらしく見えるものは数えてしまう（引き止めすぎるより緩いほうがよい）')
})

test('paths are read from the repository root; ones outside it are left out', () => {
  assert.equal(fromRoot(ROOT, '/repo/app/src/main/index.ts'), 'app/src/main/index.ts')
  assert.equal(fromRoot(ROOT, 'bridge/src/main.ts'), 'bridge/src/main.ts')
  assert.equal(fromRoot(ROOT, '/elsewhere/x.ts'), null)
  assert.equal(fromRoot(ROOT, undefined), null)
})

test('nothing changed: the agent may end', () => {
  assert.equal(stopReason({}, ''), null)
  assert.equal(stopReason(note({}, edit('/repo/README.md'), ROOT), ''), null, 'README は何も求めない')
})

test('a changed renderer file asks for the check scenarios, and to look at the pictures', () => {
  const s = note({}, edit('/repo/app/src/renderer/src/components/DiffPane.vue'), ROOT, 100)
  assert.deepEqual(pending(s).map((c) => c.kind), ['check'])
  const why = stopReason(s, 'できました')!
  assert.match(why, /npm run check/)
  assert.match(why, /DiffPane\.vue/)
  assert.match(why, /目で見て/)
  assert.match(why, /subagent_type: "verifier"/, '確認役に回す案内')
})

test('a check run after the change counts; a change after the run asks again', () => {
  let s = note({}, edit('/repo/app/src/renderer/src/store.ts'), ROOT, 100)
  assert.deepEqual(pending(s).map((c) => c.kind), ['test', 'typecheck', 'check'])
  s = note(s, bash('cd app && npm test && npm run typecheck && npm run check -- tabs'), ROOT, 200)
  assert.deepEqual(pending(s), [])
  s = note(s, edit('/repo/app/src/renderer/src/store.ts'), ROOT, 300)
  assert.deepEqual(pending(s).map((c) => c.kind), ['test', 'typecheck', 'check'])
})

test('a bridge change asks for its type check and for the user to be told to restart', () => {
  const s = note({}, edit('/repo/bridge/src/main.ts'), ROOT, 100)
  assert.deepEqual(pending(s).map((c) => c.kind), ['bridge-tsc'])
  assert.match(stopReason(s, 'できました')!, /再起動が要ります/)
  const checked = note(s, bash('npx tsc', '/repo/bridge'), ROOT, 200)
  assert.match(stopReason(checked, 'できました')!, /再起動/, '型チェックは済んでも、再起動の話がまだ')
  assert.equal(stopReason(checked, '反映には yagura の再起動が要ります。'), null)
})

test('held back once, the same changes do not hold the agent back again', () => {
  const s = { ...note({}, edit('/repo/app/src/main/index.ts'), ROOT, 100), heldAt: 150 }
  assert.deepEqual(pending(s), [])
  assert.deepEqual(restartFiles(s), [])
  assert.equal(stopReason(s, ''), null)
  const told = { ...note({}, edit('/repo/app/src/main/index.ts'), ROOT, 100), toldAt: 150 }
  assert.deepEqual(restartFiles(told), [], '一度伝えた変更は、次のターンで言わなくてよい')
})

test("this turn's reply, from the transcript", () => {
  const lines = [
    { type: 'user', message: { content: '前の依頼' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '前の返答で再起動と言った' }] } },
    { type: 'user', message: { content: '直して' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '見てみます' }, { type: 'tool_use', name: 'Edit' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'サブエージェントの再起動' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '直しました' }] } },
  ].map((e) => JSON.stringify(e))
  assert.equal(lastReply([...lines, 'not json']), '見てみます\n直しました')
})

test('run as Claude Code runs it: notes the edit, then holds the agent back once', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'verify-hook-'))
  const transcript = join(tmp, 't.jsonl')
  writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'できました' }] } }) + '\n')
  const hook = join(import.meta.dirname, '../../.claude/hooks/verify.ts')
  const run = (input: object) =>
    execFileSync('node', [hook], { input: JSON.stringify({ session_id: 's1', ...input }), env: { ...process.env, TMPDIR: tmp, CLAUDE_PROJECT_DIR: ROOT }, encoding: 'utf8' })
  assert.equal(run(edit('/repo/bridge/src/board.ts')), '')
  const out = JSON.parse(run({ hook_event_name: 'Stop', stop_hook_active: false, transcript_path: transcript }))
  assert.equal(out.decision, 'block')
  assert.match(out.reason, /cd bridge && npx tsc/)
  assert.equal(run({ hook_event_name: 'Stop', stop_hook_active: true, transcript_path: transcript }), '', '引き止めた後は終われる')
  assert.equal(run({ hook_event_name: 'Stop', stop_hook_active: false, transcript_path: transcript }), '', '同じ変更で二度は引き止めない')
  assert.equal(run({ hook_event_name: 'Stop' }), '', '入力が欠けても止まらない')
  assert.equal(execFileSync('node', [hook], { input: 'not json', encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }), '', '壊れた入力でもエージェントを止めない')
})
