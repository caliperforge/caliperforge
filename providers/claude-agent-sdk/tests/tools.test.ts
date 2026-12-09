import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
})

test('a submodule add and pin with both paths listed are allowed', () => {
  for (const command of [ADD, PIN]) expect(ran(listed(['.gitmodules', 'site/sky-ui']), command)).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'allow' })
})

test('a malformed submodule command keeps the bare refusal', () => {
  const url = 'git submodule add https://github.com/caliperforge/sky-ui.git'
  const p = listed(['.gitmodules', 'site/sky-ui'])
  for (const command of ['git submodule add --force https://github.com/caliperforge/sky-ui.git site/sky-ui', ADD.replace('https', 'http'),
    `${url} site/sky-ui/`, `${url} site/../x`, `${ADD}; git push`, 'git status']) {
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

test('the researcher reads its own long-job output and no other', () => {
  const home = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', home)
  for (const out of ['out-7', 'out-8']) {
    mkdirSync(join(home, 'cf_work', out), { recursive: true })
    writeFileSync(join(home, 'cf_work', out, 'job.log'), 'timing 1s\n')
  }
  const looks = (out: string) => [`cat ~/cf_work/${out}/job.log`, `head -n 5 ~/cf_work/${out}/job.log`, `grep timing ~/cf_work/${out}/job.log`,
    `wc -l ~/cf_work/${out}/job.log`, `ls ~/cf_work/${out}`]
  const reads = [join(home, 'cf_work', 'out-7')]
  const researcher = { ...packet(['Read', 'Grep', 'Glob', 'Bash(cf research check:*)']), seat: 'researcher', reads }
  const refused = (command: string) => ({ permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  for (const command of looks('out-7')) expect(ran(researcher, command)).toEqual({ hookEventName: 'PreToolUse', permissionDecision: 'allow' })
  for (const command of [...looks('out-8'), 'cat ~/cf_work/out-7/job.log | tee x', 'cat ~/cf_work/out-7/job.log > x',
    'grep timing ~/cf_work/out-7/job.log > ~/cf_work/out-7/y', 'cat ~/cf_work/out-7/*.log', 'tail -f ~/cf_work/out-7/job.log',
    'grep {x,/etc/passwd} ~/cf_work/out-7/job.log', 'grep /etc/p* ~/cf_work/out-7/job.log']) {
    expect(ran(researcher, command)).toMatchObject(refused(command))
  }
  const builder = { ...packet(['Read', 'Bash(npm run:*)']), seat: 'typescript_specialist', reads }
  expect(ran(builder, 'cat ~/cf_work/out-7/job.log')).toMatchObject(refused('cat ~/cf_work/out-7/job.log'))
  vi.unstubAllEnvs()
})

test('D6 fired sums every model in modelUsage', () => {
  const used = (n: number) => ({ inputTokens: n, cacheCreationInputTokens: 10, cacheReadInputTokens: 5, outputTokens: n * 2 })
  const result = { ...RESULT, modelUsage: { 'claude-opus-5-5': used(100), 'claude-sonnet-5': used(40) } } as unknown as SDKResultMessage
  expect(fired(result, Date.now(), []).usage).toMatchObject({ input: 160, cache: 10, write: 20, output: 280 })
})
