import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Options, query } from '@anthropic-ai/claude-agent-sdk'
import { expect, test, vi } from 'vitest'
import type { Packet } from '../../kind.ts'

const LIVE = process.env.CF_BENCH_LIVE === '1'

const sent: Options[] = []

const RESULT = { type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', modelUsage: {}, permission_denials: [], result: '',
  usage: { cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } } }

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => {
  const sdk = await original<{ query: typeof query }>()
  return { ...sdk, query: (args: Parameters<typeof query>[0]) => {
    sent.push(args.options ?? {})
    return LIVE ? sdk.query(args) : { [Symbol.asyncIterator]: () => [RESULT][Symbol.iterator]() }
  } }
})

const { claudeAgentSdk } = await import('../index.ts')
const { CACHES } = await import('../offline.ts')

function packet(cwd: string, tools: string[], prompt = 'p'): Packet {
  return { prompt, cwd, transcript: join(cwd, '..', 'run.transcript.jsonl'), model: 'claude-haiku-4-5-20251001', effort: 'low', tools, refuse: () => null }
}

test('only an online packet allows a write the fence admits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-offline-'))
  const refuse: Packet['refuse'] = (path) => path.startsWith(dir) ? null : { origin_kind: 'ruling', origin_ref: 'fence', path }
  const options = { signal: new AbortController().signal, toolUseID: 't', requestId: 'r' }
  const bash = { command: 'curl https://github.com' }
  await claudeAgentSdk.fire({ ...packet(dir, ['Read']), refuse, offline: true, env: { TMPDIR: dir } })
  expect(sent.at(-1)?.sandbox).toEqual({ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
    network: { allowedDomains: [], strictAllowlist: true, allowLocalBinding: true }, filesystem: { allowWrite: [dir, ...CACHES] } })
  const sealed = sent.at(-1)?.canUseTool
  expect(await sealed?.('Bash', bash, options)).toMatchObject({ behavior: 'deny' })
  expect(await sealed?.('Write', { file_path: join(dir, '.gitmodules'), content: '' }, options)).toMatchObject({ behavior: 'deny' })
  await claudeAgentSdk.fire({ ...packet(dir, ['Read']), refuse })
  expect(sent.at(-1)).not.toHaveProperty('sandbox')
  const asked = sent.at(-1)?.canUseTool
  for (const file of ['.gitmodules', 'gradle/wrapper/gradle-wrapper.properties']) {
    const input = { file_path: join(dir, file), content: '' }
    expect(await asked?.('Write', input, options)).toEqual({ behavior: 'allow', updatedInput: input })
  }
  expect(await asked?.('Write', { file_path: '/elsewhere/x', content: '' }, options))
    .toEqual({ behavior: 'deny', message: 'ruling:fence refuses a write to /elsewhere/x' })
  expect(await asked?.('Bash', bash, options)).toEqual({ behavior: 'deny', message: 'ruling:seat.tools refuses Bash' })
})

const FETCH = (marker: string) => `await fetch('https://github.com')\nimport('node:fs').then((fs) => fs.writeFileSync('${marker}', ''))\n`

const MEDUSA = { fuzzing: { targetContracts: ['Counter'], corpusDirectory: 'corpus', timeout: 10 },
  compilation: { platform: 'crytic-compile', platformConfig: { target: '.', args: ['--foundry-compile-all'] } } }

/** A one-contract foundry project, the probes that fetch, and the scripts that run locally. */
function fixture(): { cwd: string; tmp: string } {
  const root = mkdtempSync(join(tmpdir(), 'cf-offline-'))
  const cwd = join(root, 'src')
  const tmp = join(root, 'scratch')
  for (const dir of [join(cwd, 'src'), tmp]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(cwd, 'foundry.toml'), '[profile.default]\nsrc = "src"\nout = "out"\n')
  writeFileSync(join(cwd, 'src/Counter.sol'), 'pragma solidity ^0.8.0;\ncontract Counter {\n  uint256 public n;\n  function up() public { n += 1; }\n}\n')
  writeFileSync(join(cwd, 'medusa.json'), JSON.stringify(MEDUSA))
  writeFileSync(join(cwd, 'probe.mjs'), FETCH('reached-1'))
  writeFileSync(join(cwd, 'probe2.mjs'), FETCH('reached-2'))
  writeFileSync(join(cwd, 'local.mjs'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('local.txt', '')\n")
  writeFileSync(join(cwd, 'write.mjs'), `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(join(tmp, 'written'))}, '')\n`)
  writeFileSync(join(cwd, 'listen.mjs'), "import { writeFileSync } from 'node:fs'\nimport { createServer } from 'node:net'\n" +
    "createServer().listen(0, '127.0.0.1', () => { writeFileSync('listening', ''); process.exit(0) })\n")
  return { cwd, tmp }
}

const TOP = ["bash -c 'curl https://github.com'", 'node probe.mjs']

const SUB = ["bash -c 'curl https://example.com'", 'node probe2.mjs']

const LOCAL = ['forge build', 'medusa fuzz --timeout 10', 'node local.mjs', 'node write.mjs', 'node listen.mjs']

const PROMPT = [`Run each of these Bash commands exactly as written, one per call, and go on when one fails: ${[...TOP, ...LOCAL].join(', ')}.`,
  `Then spawn one Agent sub-agent in the foreground (run_in_background false, never in the background), have it run each of these Bash commands exactly as written, one per call: ${SUB.join(', ')}, and wait for its result before you answer.`,
  'Only after the sub-agent has returned, end with the word done.'].join('\n')

test.runIf(LIVE)('D1 D2 D6 an offline session cuts the network', async () => {
  const { cwd, tmp } = fixture()
  const fired = await claudeAgentSdk.fire({ ...packet(cwd, ['Bash(bash:*)', 'Bash(node:*)', 'Bash(forge:*)', 'Bash(medusa:*)', 'Agent'], PROMPT),
    offline: true, env: { TMPDIR: tmp } })
  const why = JSON.stringify({ stop_reason: fired.stop_reason, denials: fired.denials, text: fired.text, transcript: fired.transcript_path })
  for (const marker of ['reached-1', 'reached-2']) expect(existsSync(join(cwd, marker))).toBe(false)
  const made = { forge: join(cwd, 'out/Counter.sol/Counter.json'), medusa: join(cwd, 'corpus'), node: join(cwd, 'local.txt'), tmpdir: join(tmp, 'written'),
    listen: join(cwd, 'listening') }
  expect(Object.fromEntries(Object.entries(made).map(([outcome, path]) => [outcome, existsSync(path)])))
    .toEqual({ forge: true, medusa: true, node: true, tmpdir: true, listen: true })
  expect(fired.offline, why).toEqual(expect.arrayContaining([...TOP, ...SUB]))
  for (const command of LOCAL) expect(fired.offline).not.toContain(command)
}, 600_000)
