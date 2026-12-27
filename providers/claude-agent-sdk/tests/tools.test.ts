import { mkdtempSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { McpSdkServerConfigWithInstance, SDKResultMessage } from '@anthropic-ai/claude-agent-sdk'
import { expect, test, vi } from 'vitest'
import type { Packet } from '../../kind.ts'

const sent: Record<string, unknown>[] = []

const RESULT = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', modelUsage: {}, permission_denials: [], result: '',
  usage: { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } } }

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ options }: { options: Record<string, unknown> }) => {
    sent.push(options)
    return { [Symbol.asyncIterator]: () => [RESULT][Symbol.iterator]() }
  },
}))

const { claudeAgentSdk, fired, gate } = await import('../index.ts')

function packet(tools: string[]): Packet {
  return {
    prompt: 'p',
    cwd: '/tmp',
    transcript: join(mkdtempSync(join(tmpdir(), 'cf-tools-')), 'run.transcript.jsonl'),
    model: 'claude-opus-5-5',
    effort: 'high',
    tools,
    refuse: () => null,
  }
}

/** The measured defect: the reviewer was offered Bash, opened on `git log`, and the gate ended the run. */
test('a reviewer packet offers only the tools its manifest names', async () => {
  await claudeAgentSdk.fire(packet(['Read', 'Glob', 'Grep']))
  expect(sent.at(-1)?.tools).toEqual(['Read', 'Glob', 'Grep'])
  expect(sent.at(-1)?.allowedTools).toEqual(['Read', 'Glob', 'Grep'])
})

test('steps become maxTurns, and no steps sends none', async () => {
  await claudeAgentSdk.fire({ ...packet(['Read']), steps: 3 })
  expect(sent.at(-1)?.maxTurns).toBe(3)
  await claudeAgentSdk.fire(packet(['Read']))
  expect(sent.at(-1)).not.toHaveProperty('maxTurns')
})

test('servers become mcpServers, and no servers sends none', async () => {
  const servers = { github: {} as McpSdkServerConfigWithInstance }
  await claudeAgentSdk.fire({ ...packet(['Read', 'mcp__github__read']), servers })
  expect(sent.at(-1)?.mcpServers).toBe(servers)
  expect(sent.at(-1)?.tools).toEqual(['Read', 'mcp__github__read'])
  await claudeAgentSdk.fire(packet(['Read']))
  expect(sent.at(-1)).not.toHaveProperty('mcpServers')
})

test('Bash is offered once, bare; patterns stay on allowedTools', async () => {
  const tools = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash(gradle:*)', 'Bash(./gradlew:*)']
  await claudeAgentSdk.fire(packet(tools))
  expect(sent.at(-1)?.tools).toEqual(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'])
  expect(sent.at(-1)?.allowedTools).toEqual(tools)
})

test('D5 Agent is offered and allowed', async () => {
  await claudeAgentSdk.fire(packet(['Read', 'Edit', 'Agent', 'Bash(forge:*)']))
  expect(sent.at(-1)?.tools).toEqual(['Read', 'Edit', 'Agent', 'Bash'])
  expect(sent.at(-1)?.allowedTools).toEqual(['Read', 'Edit', 'Agent', 'Bash(forge:*)'])
})

const ADD = 'git submodule add https://github.com/caliperforge/sky-ui.git site/sky-ui'
const PIN = 'git -C site/sky-ui checkout 2f257aae'
const SHA = '554715b9a0c2d1e3f4a5b6c7d8e9f0a1b2c3d4e5'
const FETCH = `git -C site/sky-ui fetch https://github.com/caliperforge/sky-ui.git ${SHA}`
const SET_URL = 'git submodule set-url site/sky-ui https://github.com/caliperforge/sky-ui.git'

function listed(paths: string[], tools = ['Read', 'Bash(git submodule add:*)']): Packet {
  return { ...packet(tools), refuse: (path) => paths.includes(path) ? null : { origin_kind: 'ruling', origin_ref: 'seat.write_paths', path } }
}

function judged(p: Packet, command: string) {
  return gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd: '/tmp' })
}

function ran(p: Packet, command: string) {
  return judged(p, command).hookSpecificOutput
}

test('a submodule add off the files list names the path', () => {
  expect(ran(listed(['.gitmodules']), ADD)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason:
    "ruling:seat.tools refuses git submodule add for site/sky-ui: site/sky-ui is not on this job's files list (cf files <plan> add site/sky-ui)" })
})

test('a pin with .gitmodules unlisted names .gitmodules first', () => {
  const reason = "ruling:seat.tools refuses git checkout for site/sky-ui: .gitmodules is not on this job's files list (cf files <plan> add .gitmodules)"
  for (const paths of [['site/sky-ui'], []]) expect(ran(listed(paths), PIN)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: reason })
  expect(ran(listed(['site/sky-ui']), SET_URL)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: reason.replace('git checkout', 'git submodule set-url') })
})

test('a submodule add and pin with both paths listed are allowed', () => {
  for (const command of [ADD, PIN, FETCH, FETCH.replace('fetch', 'fetch --depth 1'), SET_URL]) expect(ran(listed(['.gitmodules', 'site/sky-ui']), command)).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'allow' })
})

test('a malformed submodule command keeps the bare refusal', () => {
  const url = 'git submodule add https://github.com/caliperforge/sky-ui.git'
  const p = listed(['.gitmodules', 'site/sky-ui'])
  for (const command of ['git submodule add --force https://github.com/caliperforge/sky-ui.git site/sky-ui', ADD.replace('https', 'http'),
    `${url} site/sky-ui/`, `${url} site/../x`, `${ADD}; git push`, 'git status',
    FETCH.replace('https', 'http'), `git -C site/sky-ui fetch origin ${SHA}`, FETCH.replace('github.com', 'gitlab.com'), FETCH.replace(SHA, '554715b9'),
    FETCH.replace('fetch', 'fetch --unshallow'), FETCH.replace('fetch', 'fetch --force'), FETCH.replace('site/sky-ui', '../x'),
    SET_URL.replace('set-url', 'set-url --'), SET_URL.replace('github.com', 'gitlab.com'), `${SET_URL}/`,
    `${FETCH}; git push`, `${SET_URL} && curl x`]) {
    expect(ran(p, command)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
  expect(ran(listed(['.gitmodules', 'site/sky-ui'], ['Read']), ADD)).toMatchObject({ permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(ADD)}` })
})

const LOG = ['Read', 'Bash(git submodule add:*)', 'Bash(git log:*)']

test('a submodule seat holding git log runs git log', () => {
  expect(judged(listed([], LOG), 'git log --numstat main')).toEqual({ continue: true })
})

test('git log that writes, other git, and chains stay refused', () => {
  for (const command of ['git log --output=x main', 'git log --output x', "git log '--output=x'", 'git status', 'git push origin HEAD',
    'git -C ../x log', 'git log main | tee out', 'git log; rm x']) {
    expect(ran(listed([], LOG), command)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})

test('a submodule seat with no git pattern refuses other git', () => {
  const p = listed([], ['Read', 'Bash(uv run:*)', 'Bash(uv sync:*)', 'Bash(just:*)', 'Bash(git submodule add:*)'])
  for (const command of ['git log --numstat main', 'git status', 'git diff']) {
    expect(ran(p, command)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})

test('no seat reads under its reads by a command its tools refuse', () => {
  const command = 'cat ~/cf_work/out-7/job.log'
  for (const seat of readdirSync(join(import.meta.dirname, '../../../seats'))) {
    const p = { ...packet(['Read', 'Grep', 'Glob']), seat, reads: [join(homedir(), 'cf_work', 'out-7')] }
    expect(ran(p, command)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})

test('D6 fired sums every model in modelUsage', () => {
  const used = (n: number) => ({ inputTokens: n, cacheCreationInputTokens: 10, cacheReadInputTokens: 5, outputTokens: n * 2 })
  const result = { ...RESULT, modelUsage: { 'claude-opus-5-5': used(100), 'claude-sonnet-5': used(40) } } as unknown as SDKResultMessage
  expect(fired(result, Date.now(), []).usage).toMatchObject({ input: 160, cache: 10, write: 20, output: 280 })
})
