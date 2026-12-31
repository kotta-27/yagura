// How an agent pane builds its conversation from the bridge's events.
// Run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEvent, canSwitchTo, distinctTitles, fmtDuration, groupEntries, isSubagent, modelLabel, outputGist, plural, turnChanges, newAgent, runningSubagents, subagentKind, subagentState, subagentTitle, takeBackUnanswered, toolById } from '../src/renderer/src/agent.ts'

function session() {
  const a = newAgent('x', '/w', '', 'default')
  const ev = (e: Record<string, unknown>) => applyEvent(a, { id: 'x', ...e })
  ev({ ev: 'user', text: 'go' })
  return { a, ev }
}
const result = (toolUseId: string, sub: string | null, at = 0, isError = false) => ({ ev: 'tool_result', toolUseId, text: 'r', images: [], isError, sub, at })

test('subagents running at once keep their own calls', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'A', name: 'Agent', input: {}, sub: null, at: 1 })
  ev({ ev: 'tool_use', toolUseId: 'B', name: 'Agent', input: {}, sub: null, at: 1 })
  ev({ ev: 'tool_use', toolUseId: 'a1', name: 'Grep', input: {}, sub: 'A' })
  ev({ ev: 'tool_use', toolUseId: 'b1', name: 'Read', input: {}, sub: 'B' })
  ev({ ev: 'text', text: 'hmm', sub: 'A' })
  assert.equal(a.entries.length, 3)
  assert.deepEqual(toolById(a, 'A')!.children.map((c) => c.kind), ['tool', 'assistant'])
  assert.equal(toolById(a, 'B')!.children.length, 1)
})

test('a subagent started by a subagent sits inside it', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'A', name: 'Agent', input: {}, sub: null })
  ev({ ev: 'tool_use', toolUseId: 'A2', name: 'Task', input: {}, sub: 'A' })
  ev({ ev: 'tool_use', toolUseId: 'x', name: 'Bash', input: {}, sub: 'A2' })
  assert.equal(toolById(a, 'x')!.sub, 'A2')
  assert.equal(runningSubagents(a).length, 2)
})

test('one waited for ends with its call; one in the background with its notification', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'F', name: 'Agent', input: {}, sub: null, at: 1 })
  ev({ ev: 'task', taskId: 'tf', toolUseId: 'F', background: false })
  ev(result('F', null, 9))
  assert.equal(subagentState(toolById(a, 'F')!), 'ok')

  ev({ ev: 'tool_use', toolUseId: 'G', name: 'Agent', input: {}, sub: null, at: 1 })
  ev({ ev: 'task', taskId: 'tg', toolUseId: 'G', background: true })
  ev(result('G', null, 2))
  ev({ ev: 'result', ok: true, cost: 0, turns: 1, durationMs: 1 })
  assert.equal(subagentState(toolById(a, 'G')!), 'running')
  ev({ ev: 'task_done', taskId: 'tg', toolUseId: 'G', status: 'completed', summary: 'found', at: 7 })
  assert.equal(subagentState(toolById(a, 'G')!), 'ok')
  assert.equal(toolById(a, 'G')!.task!.summary, 'found')
})

test('moved to the background while running, it runs on past its call', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'D', name: 'Agent', input: {}, sub: null })
  ev({ ev: 'task', taskId: 'td', toolUseId: 'D', background: false })
  ev({ ev: 'task_update', taskId: 'td', background: true, status: null })
  ev(result('D', null))
  assert.equal(subagentState(toolById(a, 'D')!), 'running')
  ev({ ev: 'restored' })
  assert.equal(subagentState(toolById(a, 'D')!), 'stopped', 'アプリの終了で止まった扱い')
})

test('a subagent woken up again by SendMessage shows as that subagent', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'H', name: 'Agent', input: { description: 'Review the layout', subagent_type: 'Explore' }, sub: null })
  ev({ ev: 'task', taskId: 'agent-h', toolUseId: 'H', background: true })
  ev(result('H', null))
  ev({ ev: 'restored' })
  ev({ ev: 'user', text: 'go on' })
  ev({ ev: 'tool_use', toolUseId: 'M', name: 'SendMessage', input: { to: 'agent-h', message: 'Carry on' }, sub: null })
  const msg = toolById(a, 'M')!
  assert.ok(!isSubagent(msg), 'ただのメッセージのうちは普通の行')
  ev({ ev: 'task', taskId: 'agent-h', toolUseId: 'M', background: true })
  ev(result('M', null))
  assert.ok(isSubagent(msg))
  assert.equal(subagentTitle(msg), 'Review the layout')
  assert.equal(subagentKind(msg), 'Explore')
  assert.deepEqual(runningSubagents(a), [msg])
  ev({ ev: 'tool_use', toolUseId: 'r1', name: 'Read', input: {}, sub: null })
  ev({ ev: 'tool_use', toolUseId: 'r2', name: 'Read', input: {}, sub: null })
  assert.ok(groupEntries(a.entries).some((b) => b.kind === 'entry' && b.entry === msg), '隣の読み込みとまとめられず、カードとして出る')
  ev({ ev: 'task_done', taskId: 'agent-h', toolUseId: 'M', status: 'completed', summary: 'done', at: 3 })
  assert.equal(subagentState(msg), 'ok')
  assert.equal(subagentState(toolById(a, 'H')!), 'stopped', '最初の呼び出しはそのまま')
})

test('a failed subagent call fails it', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'E', name: 'Agent', input: {}, sub: null })
  ev({ ev: 'task', taskId: 'te', toolUseId: 'E', background: false })
  ev(result('E', null, 0, true))
  assert.equal(subagentState(toolById(a, 'E')!), 'err')
})

test('a message from a subagent no longer known goes to the conversation', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'z', name: 'Read', input: {}, sub: 'gone' })
  assert.equal(a.entries.at(-1)!.kind, 'tool')
})

test('a run of quiet tool calls is one block; edits and subagents stand alone', async () => {
  const { groupEntries, groupSummary } = await import('../src/renderer/src/agent.ts')
  const { a, ev } = session()
  const use = (id: string, name: string, input: Record<string, unknown> = {}) => ev({ ev: 'tool_use', toolUseId: id, name, input, sub: null })
  use('r1', 'Read', { file_path: '/w/a.ts' })
  use('r2', 'Read', { file_path: '/w/b.ts' })
  ev({ ev: 'thinking', text: 'hmm', sub: null })
  use('g1', 'Grep', { pattern: 'x' })
  use('b1', 'Bash', { command: 'ls' })
  use('b2', 'Bash', { command: 'pwd' })
  use('e1', 'Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' })
  use('r3', 'Read', { file_path: '/w/c.ts' })
  ev({ ev: 'text', text: 'done', sub: null })
  const blocks = groupEntries(a.entries)
  assert.deepEqual(blocks.map((b) => (b.kind === 'group' ? `group:${b.tools.length}` : b.entry.kind)), ['user', 'group:5', 'tool', 'tool', 'assistant'])
  const g = blocks[1]
  assert.ok(g.kind === 'group')
  assert.equal(g.items.length, 6, '間の思考も含む')
  assert.equal(groupSummary(g.tools), 'Read 2 files, searched for 1 pattern, ran 2 shell commands')
  const one = (name: string, input = {}) => ({ kind: 'tool', toolUseId: name, name, input, status: 'ok', result: '', images: [], sub: null, open: false, children: [], startedAt: null, endedAt: null, task: null }) as const
  assert.equal(groupSummary([one('Read', { file_path: '/a' }), one('Bash'), one('Bash')] as any), 'Read 1 file, ran 2 shell commands')
  assert.equal(groupSummary([one('WebSearch'), one('WebFetch'), one('WebFetch')] as any), 'Searched the web once, fetched 2 URLs')
  const browser = [one('mcp__yagura__browser_snapshot'), one('mcp__yagura__browser_click'), one('mcp__yagura__browser_type')]
  assert.equal(groupSummary([one('mcp__yagura__preview'), ...browser] as any), 'Showed a preview, used the preview 3 times')
  assert.equal(groupSummary([one('Read', { file_path: '/a' }), one('mcp__yagura__whiteboard')] as any), 'Read 1 file, drew a whiteboard')
  assert.equal(groupSummary([one('mcp__yagura__whiteboard_parts'), one('mcp__yagura__whiteboard')] as any), 'Looked up the whiteboard parts, drew a whiteboard')
})

test('browser tool calls name what they act on', async () => {
  const { toolLabel, toolSummary } = await import('../src/renderer/src/agent.ts')
  assert.equal(toolLabel('mcp__yagura__browser_click'), 'browser_click')
  assert.equal(toolSummary('mcp__yagura__browser_click', { ref: 3 }, '/w', '/h'), '[3]')
  assert.equal(toolSummary('mcp__yagura__browser_click', { selector: '#save' }, '/w', '/h'), '#save')
  assert.equal(toolSummary('mcp__yagura__browser_type', { ref: 2, text: 'hello', submit: true }, '/w', '/h'), '[2] "hello"')
  assert.equal(toolSummary('mcp__yagura__browser_scroll', { direction: 'down' }, '/w', '/h'), 'down')
  assert.equal(toolSummary('mcp__yagura__browser_press', { key: 'Shift+Tab' }, '/w', '/h'), 'Shift+Tab')
  assert.equal(toolSummary('mcp__yagura__browser_wait_for', { text: 'Done', timeout: 30 }, '/w', '/h'), '"Done"')
  assert.equal(toolSummary('mcp__yagura__browser_visit', { pages: ['/', '/sign-in'] }, '/w', '/h'), '/ /sign-in')
  assert.equal(toolSummary('mcp__yagura__browser_record_start', { selector: '.menu' }, '/w', '/h'), '.menu')
  assert.equal(toolSummary('mcp__yagura__browser_record_start', {}, '/w', '/h'), 'whole page')
  assert.equal(toolSummary('mcp__yagura__browser_record_stop', { text: 'Answered' }, '/w', '/h'), '"Answered"')
  assert.equal(toolSummary('mcp__yagura__browser_wait_for', { gone: 'Loading', selector: '.answer' }, '/w', '/h'), 'gone "Loading" .answer')
})

test('a new request drops the last name at once; a late name for an earlier request is ignored', async () => {
  const { lastRequest } = await import('../src/renderer/src/agent.ts')
  const { a, ev } = session()
  ev({ ev: 'summary', text: 'コマンド集約実装', turn: 1 })
  ev({ ev: 'tool_use', toolUseId: 't', name: 'TodoWrite', sub: null, input: { todos: [{ content: 'x', status: 'in_progress' }] } })
  assert.equal(a.summary, 'コマンド集約実装')
  ev({ ev: 'user', text: '全画面にすると開けなくなった' })
  assert.equal(a.summary, null, 'すぐに消える')
  assert.equal(lastRequest(a), '全画面にすると開けなくなった', 'その間は依頼文')
  assert.deepEqual(a.todos, [])
  ev({ ev: 'summary', text: 'コマンド集約の仕上げ', turn: 1 })
  assert.equal(a.summary, null, '前の依頼の遅れた要約は使わない')
  ev({ ev: 'summary', text: '全画面でサイドバーが開けない', turn: 2 })
  assert.equal(a.summary, '全画面でサイドバーが開けない')
})

test('a command\'s output reads as its telling line, else its last', () => {
  assert.equal(outputGist('compiling\nlinking\nbuilt in 2s'), 'built in 2s  (3 lines)')
  assert.equal(outputGist('running 12 tests\nok\nTests: 11 passed, 1 failed\ndone'), 'Tests: 11 passed, 1 failed  (4 lines)')
  assert.equal(outputGist('one line'), 'one line')
  assert.equal(outputGist('npm ERR! x\nError: expected 200, got 500\nat foo', true), 'Error: expected 200, got 500  (3 lines)', '失敗は最初のエラー行')
})

test('titles side by side drop the opening words they share', () => {
  assert.deepEqual(distinctTitles(['Find unused deps in packages/api', 'Find unused deps in packages/web']), ['…packages/api', '…packages/web'])
  assert.deepEqual(distinctTitles(['Review a', 'Review b']), ['Review a', 'Review b'], '共通部分が短ければそのまま')
  assert.deepEqual(distinctTitles(['only one']), ['only one'])
})

test('counts and durations read as words', () => {
  assert.equal(plural(1, 'turn'), '1 turn')
  assert.equal(plural(3, 'file'), '3 files')
  assert.equal(fmtDuration(4.04), '4.0s')
  assert.equal(fmtDuration(194), '3m 14s')
})

test('a turn tells what its edits changed, its subagents\' too', () => {
  const { a, ev } = session()
  ev({ ev: 'tool_use', toolUseId: 'e1', name: 'Edit', input: { file_path: '/w/a.ts', old_string: 'x\ny', new_string: 'x\nz\nw' }, sub: null })
  ev(result('e1', null))
  ev({ ev: 'tool_use', toolUseId: 'S', name: 'Agent', input: {}, sub: null })
  ev({ ev: 'tool_use', toolUseId: 'w1', name: 'Write', input: { file_path: '/w/b.ts', content: 'a\nb' }, sub: 'S' })
  ev(result('w1', 'S'))
  ev({ ev: 'tool_use', toolUseId: 'e2', name: 'Edit', input: { file_path: '/w/c.ts', old_string: 'q', new_string: 'r' }, sub: null })
  ev(result('e2', null, 0, true))
  ev({ ev: 'result', ok: true, cost: 0, turns: 2, durationMs: 1000 })
  const end = a.entries.length - 1
  assert.deepEqual(turnChanges(a.entries, end), { files: 2, add: 4, del: 1 }, '失敗した編集は数えない')
  ev({ ev: 'user', text: 'again' })
  ev({ ev: 'result', ok: true, cost: 0, turns: 1, durationMs: 1000 })
  assert.equal(turnChanges(a.entries, a.entries.length - 1), null, '何も変えないターン')
})

test('an interrupted turn ends as interrupted, not failed', () => {
  const { a, ev } = session()
  a.stopping = true
  ev({ ev: 'result', ok: false, cost: 0, turns: 1, durationMs: 4000 })
  const done = a.entries.at(-1)!
  assert.ok(done.kind === 'done' && done.stopped)
  assert.ok(!a.stopping)
})

test('a guess at the next message is kept until the next request', () => {
  const { a, ev } = session()
  ev({ ev: 'suggestion', text: 'too early' })
  assert.ok(!a.suggestion, '作業中に来たものは捨てる')
  ev({ ev: 'result', ok: true, cost: 0, turns: 1, durationMs: 1 })
  ev({ ev: 'suggestion', text: ' run the tests ' })
  assert.equal(a.suggestion, 'run the tests')
  ev({ ev: 'user', text: 'something else' })
  assert.equal(a.suggestion, null)
})

test('the model chip says which model Default is', () => {
  const models = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', description: '' },
    { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8', description: '' },
  ]
  assert.equal(modelLabel(models, 0, null), 'Default (Opus 5.5)', 'before the session starts: what Default stands for')
  assert.equal(modelLabel(models, 0, 'default'), 'Default (Opus 5.5)', 'just switched back to Default')
  assert.equal(modelLabel(models, 0, 'claude-opus-4-8'), 'Default (Opus 4.8)', 'what the session reported running wins')
  assert.equal(modelLabel(models, 0, 'claude-new-model'), 'Default (claude-new-model)', 'a model not in the list goes by its id')
  assert.equal(modelLabel(models, 2, 'claude-sonnet-5-5'), 'Sonnet 5.5', 'other choices name themselves')
  assert.equal(modelLabel([{ value: 'default', displayName: 'Default', description: '' }], 0, null), 'Default', 'nothing to say when Default does not tell')
  assert.equal(modelLabel([], -1, 'claude-opus-5-5'), 'claude-opus-5-5', 'no list yet')
  assert.equal(modelLabel([], -1, null), 'default')
})

test('a conversation stays with Claude or with this machine, where it began', () => {
  const local = newAgent('x', '/tmp', 'ollama:qwen3:30b', 'default')
  assert.ok(canSwitchTo(local, 'opus'), 'nothing said yet: any model')
  applyEvent(local, { ev: 'user', id: 'x', text: 'hi' })
  assert.ok(!canSwitchTo(local, 'opus') && !canSwitchTo(local, 'default'))
  assert.ok(canSwitchTo(local, 'ollama:llama3.3:70b'), 'another one of this machine')

  // Shown again after a quit, with another default by then: it goes on with the model it ran on.
  const again = newAgent('y', '/tmp', 'default', 'default')
  applyEvent(again, { ev: 'init', id: 'y', sessionId: 's', model: 'ollama:qwen3:30b', mode: 'default', apiKeySource: 'ANTHROPIC_API_KEY' })
  assert.equal(again.modelChoice, 'ollama:qwen3:30b')
  assert.equal(again.apiBilled, false, 'nothing is billed')
  const claude = newAgent('z', '/tmp', 'ollama:qwen3:30b', 'default')
  applyEvent(claude, { ev: 'init', id: 'z', sessionId: 's', model: 'claude-opus-5-5', mode: 'default', apiKeySource: 'none' })
  assert.equal(claude.modelChoice, null)
})

test('a command run with ! shows its output as it comes, then how it ended', async () => {
  const { plainText } = await import('../src/renderer/src/agent.ts')
  const { a, ev } = session()
  ev({ ev: 'shell_start', runId: 's1', command: 'npm test' })
  const run = a.entries.at(-1)!
  assert.equal(run.kind, 'shell')
  ev({ ev: 'shell_output', runId: 's1', text: 'ok 1\n' })
  ev({ ev: 'shell_output', runId: 's1', text: '\x1b[32mok 2\x1b[0m\n' })
  assert.ok(run.kind === 'shell' && run.running && run.output === 'ok 1\n\x1b[32mok 2\x1b[0m\n')
  assert.equal(plainText(run.kind === 'shell' ? run.output : ''), 'ok 1\nok 2\n', '色の指定は表示から外す')
  ev({ ev: 'shell_done', runId: 's1', output: 'ok 1\nok 2\n', code: 0, ms: 1200 })
  assert.ok(run.kind === 'shell' && !run.running && run.code === 0 && run.ms === 1200)
  assert.equal(a.phase, 'running', 'Claude の状態は変えない')
})

test('what a ! command showed goes along with the next message, once', () => {
  const { a, ev } = session()
  ev({ ev: 'shell_start', runId: 's1', command: 'git status' })
  ev({ ev: 'shell_done', runId: 's1', output: 'nothing to commit\n', code: 0, ms: 30 })
  ev({ ev: 'shell_start', runId: 's2', command: 'false' })
  ev({ ev: 'shell_done', runId: 's2', output: '', code: 1, ms: 5 })
  ev({ ev: 'shell_start', runId: 's3', command: 'sleep 99' })
  ev({ ev: 'shell_done', runId: 's3', output: '', code: null, signal: 'SIGTERM', ms: 900 })
  assert.deepEqual(a.shellNotes, [
    'The user ran a shell command in the working directory: `git status` (exit code 0)\n```\nnothing to commit\n```',
    'The user ran a shell command in the working directory: `false` (exit code 1)\n(no output)',
    'The user ran a shell command in the working directory: `sleep 99` (stopped (SIGTERM))\n(no output)',
  ])
  // Sent (the message's own event comes back): they went with it, and do not go again.
  ev({ ev: 'user', text: 'why?' })
  assert.deepEqual(a.shellNotes, [])
})

test('a long output goes along cut to its end', async () => {
  const { SHELL_NOTE_MAX } = await import('../src/renderer/src/agent.ts')
  const { a, ev } = session()
  ev({ ev: 'shell_start', runId: 's1', command: 'seq 100000' })
  ev({ ev: 'shell_done', runId: 's1', output: 'x'.repeat(SHELL_NOTE_MAX) + 'THE END', code: 0, ms: 5 })
  assert.match(a.shellNotes[0], /… \(earlier output left out\)\nx+THE END\n```$/)
  assert.ok(a.shellNotes[0].length < SHELL_NOTE_MAX + 200)
})

test('the time it last wrote to the user: the request, then each reply with words in it', () => {
  const { a, ev } = session()
  const asked = a.saidAt
  assert.ok(asked && asked <= Date.now(), 'the request starts the clock')
  a.saidAt = 1
  ev({ ev: 'tool_use', toolUseId: 't1', name: 'Bash', input: { command: 'ls' }, sub: null })
  ev({ ev: 'text', text: '   ', sub: null })
  assert.equal(a.saidAt, 1, 'neither a tool nor an empty reply counts')
  ev({ ev: 'text', text: 'Found it', sub: 'task-1' })
  assert.equal(a.saidAt, 1, "a subagent's words are not to the user")
  ev({ ev: 'text', text: 'Found the cause.', sub: null })
  assert.ok(a.saidAt > 1)
})

test('stopped before any answer, the message goes back to the input, ahead of what was typed since', () => {
  const { a, ev } = session()
  const shot = { path: '/tmp/a.png', label: 'a.png' }
  a.unanswered = { text: 'Fix the header', attachments: [shot] }
  ev({ ev: 'status', state: 'running' })
  a.input = 'and the footer'
  assert.equal(takeBackUnanswered(a), true)
  assert.equal(a.input, 'Fix the header\nand the footer')
  assert.deepEqual(a.attachments, [shot])
  assert.equal(takeBackUnanswered(a), false, 'given back once')
  assert.equal(a.input, 'Fix the header\nand the footer')
})

test('once the agent has started on the message, stopping leaves the input as it is', () => {
  for (const answer of [{ ev: 'delta', text: 'Look' }, { ev: 'thinking', text: 'hmm' }, { ev: 'tool_use', toolUseId: 't1', name: 'Read', input: {} }, { ev: 'permission', reqId: 'r1', tool: 'Bash', input: {} }, { ev: 'result', ok: true, cost: 0, turns: 1, durationMs: 1 }]) {
    const { a, ev } = session()
    a.unanswered = { text: 'Fix the header', attachments: [] }
    ev(answer)
    assert.equal(takeBackUnanswered(a), false, answer.ev)
    assert.equal(a.input, '', answer.ev)
  }
})
