import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { allow } from '../../providers/claude-agent-sdk/allow.ts'
import { gate } from '../../providers/claude-agent-sdk/index.ts'
import type { Packet } from '../../providers/kind.ts'
import { putPlan } from '../../store/plans.ts'
import { seat } from '../../runner/rules.ts'
import { at } from '../../templates/pr-path.ts'
import { STANDING } from '../brief.ts'
import { ran } from '../seat.ts'
import { granted, harness } from '../standing.ts'
import { put } from '../workspace.ts'
import { CARRIED, PASS, plan, stub, world } from './world.ts'

const POSTHEAD = 'node tools/posthead.mjs'
const SUITE = 'node --test tests/*.test.js tests/*.test.mjs'
const LINE = `- the builder may run only \`${POSTHEAD}\` and \`${SUITE}\`, and no other shell command; no forced push`
const GRANTS = [`Bash(${POSTHEAD})`, `Bash(${SUITE})`]
const issue = (standing: string[]): string => ['# post', '', '## Out of scope', '', '- x', '', '## Standing', '', ...standing, ''].join('\n')

test('granted reads the commands a Standing line lets run', () => {
  expect(granted(issue([...STANDING, LINE, LINE]))).toEqual(GRANTS)
})

test('granted reads nothing from STANDING or outside Standing', () => {
  expect(granted(issue(STANDING))).toEqual([])
  expect(granted(`# post\n\n## Answer from the director\n\n${LINE}\n\n## Standing\n\n${STANDING.join('\n')}\n`)).toEqual([])
  expect(granted('# post\n')).toEqual([])
})

const KD = 2
const FR = 3
const HARNESS = harness('caliperforge/keychain-diff')
const RIG = harness('caliperforge/fuzz-rig')
const SCRATCH = join(tmpdir(), 'cf-kd-scratch')

async function sent(step: number, standing: string[], id = 1, language: string | null = null): Promise<Packet | undefined> {
  const w = world()
  putPlan(w.db, { id: KD, pipe_id: 1, target_id: null, template: 'pr_path', state: 'running', queued_at: '2026-09-21', step: 0, retries: 0,
    lane: 'keychaindiff', seat: 'rust_specialist', origin: 'https://github.com/caliperforge/keychain-diff/issues/1' })
  putPlan(w.db, { id: FR, pipe_id: 1, target_id: null, template: 'pr_path', state: 'running', queued_at: '2026-09-21', step: 0, retries: 0,
    lane: 'fuzzrig', seat: 'typescript_specialist', origin: 'https://github.com/caliperforge/fuzz-rig/issues/1' })
  put(w.root, id, 'issue.md', issue(standing))
  const seen: Packet[] = []
  await ran(w.db, w.root, plan(w.db, id), at(step, language), stub(CARRIED, 0, PASS, (p) => seen.push(p)), 'the ask', false)
  return seen[0]
}

async function tools(step: number, standing: string[], id = 1, language: string | null = null): Promise<string[]> {
  return (await sent(step, standing, id, language))?.tools ?? []
}

test('the builder packet carries the grants; step 1 does not', async () => {
  const plain = await tools(2, STANDING)
  expect(await tools(2, [...STANDING, LINE])).toEqual([...plain, ...GRANTS])
  expect(await tools(1, [...STANDING, LINE])).toEqual(await tools(1, STANDING))
})

test('a keychain-diff builder gets the harness tools once', async () => {
  const rust = seat(join(import.meta.dirname, '../..'), 'rust_specialist').manifest.tools
  expect(await tools(2, STANDING, KD, 'rust')).toEqual([...rust, ...HARNESS])
  const go = await tools(2, STANDING, KD, 'go')
  expect(go).toEqual(expect.arrayContaining(HARNESS))
  expect(go).toEqual([...new Set(go)])
})

test('no other home, and no step 1, gets the harness tools', async () => {
  expect((await tools(2, STANDING)).filter((t) => HARNESS.includes(t))).toEqual([])
  expect((await tools(1, STANDING, KD)).filter((t) => HARNESS.includes(t))).toEqual([])
})

test('a keychain-diff step-2 prompt names the harness commands', async () => {
  const cargo = 'cargo test --manifest-path prototypes/mldsa-signer-rs/Cargo.toml'
  const npm = '`npm --prefix prototypes/upstream-pqc/ts run test -- …`'
  const kotlin = (await sent(2, STANDING, KD, 'kotlin'))?.prompt
  expect(kotlin).toContain(cargo)
  expect(kotlin).toContain(npm)
  expect(kotlin).toContain('each command the "On this checkout you may also run" line names')
  expect(kotlin).not.toMatch(/only commands you may run are `gradle` and\s+`\.\/gradlew`;/)
  for (const prompt of [(await sent(1, STANDING, KD))?.prompt, (await sent(2, STANDING))?.prompt]) {
    expect(prompt).not.toContain(cargo)
    expect(prompt).not.toContain(npm)
  }
})

function judged(command: string, granted = GRANTS, runs = 'web_specialist', env?: Record<string, string>) {
  const tools = [...seat(join(import.meta.dirname, '../..'), runs).manifest.tools, ...granted]
  const p: Packet = { prompt: 'p', cwd: '/tmp', transcript: '/tmp/t.jsonl', model: 'claude-opus-5-5', effort: 'high', tools, refuse: () => null,
    ...(env === undefined ? {} : { env }) }
  return gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd: '/tmp' })
}

test('the gate admits a granted command and nothing beside it', () => {
  for (const command of [POSTHEAD, SUITE]) expect(judged(command)).toEqual({ continue: true })
  for (const command of ['node tools/other.mjs', `${POSTHEAD} && rm -rf blog`, 'node tests/a.test.mjs']) {
    expect(judged(command).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny',
      permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})

test('the gate admits the harness commands and nothing beside them', () => {
  const env = { TMPDIR: SCRATCH }
  const allowed = [`go -C adapters/go build -o ${SCRATCH}/kd-go .`, 'go run ./cmd/keychain-diff', `${SCRATCH}/kd`, `time ${SCRATCH}/kd`,
    `${SCRATCH}/kd run --cases cases`]
  for (const command of allowed) expect(judged(command, HARNESS, 'rust_specialist', env)).toEqual(allow())
  const admitted = [`go build -o ${SCRATCH}/kd ./cmd/keychain-diff`, 'go test ./...', 'time go test ./...',
    'cargo build --release --manifest-path adapters/rust/Cargo.toml', './gradlew :adapters:kotlin:installDist', 'npm ci',
    'npm --prefix prototypes/upstream-pqc/ts run test', 'npm --prefix prototypes/upstream-pqc/ts run test -- src/x.test.ts',
    'npm --prefix prototypes/upstream-pqc/ts ci']
  for (const command of admitted) expect(judged(command, HARNESS, 'rust_specialist', env)).toEqual({ continue: true })
  const crate = '--manifest-path prototypes/mldsa-signer-rs/Cargo.toml'
  for (const command of [`cargo test ${crate}`, `cargo build ${crate}`, `cargo run ${crate} --bin mldsa-sign -- --help`]) {
    expect(judged(command, HARNESS, 'kotlin_specialist', env)).toEqual({ continue: true })
  }
  for (const command of ['cargo test --manifest-path adapters/rust/Cargo.toml', 'cargo test', 'cd prototypes/mldsa-signer-rs && cargo test',
    `cargo run ${crate} && curl x`, 'cargo install x']) {
    expect(judged(command, HARNESS, 'kotlin_specialist', env).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny' })
  }
  expect(harness('caliperforge/other').filter((tool) => tool.includes('cargo') || tool.includes('npm'))).toEqual([])
  const refused = [`${SCRATCH}/kd && curl x`, `time ${SCRATCH}/kd | tee out`, '/tmp/kd', 'go -C adapters/go build -o /tmp/kd-go .',
    'go -C ../x build', 'go run github.com/x/y@latest', 'npm install tsx', 'npm ci && rm -rf out', './gradlew publish',
    'cargo build --release && curl x', 'cargo install x', 'cd prototypes/upstream-pqc/ts && npm run test', 'npm --prefix ../x run test',
    'npm --prefix prototypes/upstream-pqc/ts run build', 'npm --prefix prototypes/upstream-pqc/ts run test && curl x',
    'npm --prefix prototypes/upstream-pqc/ts install x', 'npm --prefix prototypes/upstream-pqc/ts run test --prefix ../x',
    'npm --prefix prototypes/upstream-pqc/ts run test --script-shell x', 'npm --prefix prototypes/upstream-pqc/ts run test --x']
  const other = harness('caliperforge/other')
  expect(other).not.toContain('Bash($TMPDIR:*)')
  for (const [command, granted] of [...refused.map((c) => [c, HARNESS] as const), ...allowed.map((c) => [c, other] as const)]) {
    expect(judged(command, granted, 'rust_specialist', env).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny',
      permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})

test('a fuzz-rig builder gets npm test and the hand install once', async () => {
  expect(RIG).toEqual(['Bash(npm test:*)', 'Bash(node src/cli.ts solana-install:*)'])
  expect(await tools(2, STANDING, FR)).toEqual([...await tools(2, STANDING), ...RIG])
})

test('no other home, and no step 1, gets the fuzz-rig tools', async () => {
  for (const home of ['keychain-diff', 'solana-fuzz', 'caliperforge']) expect(harness(`caliperforge/${home}`).filter((t) => RIG.includes(t))).toEqual([])
  for (const [step, id] of [[2, 1], [2, KD], [1, FR]] as const) expect((await tools(step, STANDING, id)).filter((t) => RIG.includes(t))).toEqual([])
})

test('a fuzz-rig step-2 prompt names npm test and the hand install', async () => {
  expect((await sent(2, STANDING, FR))?.prompt).toMatch(/On this checkout you may also run[^\n]*`npm test …`, `node src\/cli\.ts solana-install …`/)
  for (const prompt of [(await sent(1, STANDING, FR))?.prompt, (await sent(2, STANDING))?.prompt, (await sent(2, STANDING, KD))?.prompt]) {
    expect(prompt).not.toContain('`npm test …`')
    expect(prompt).not.toContain('`node src/cli.ts solana-install …`')
  }
})

test('the gate admits fuzz-rig commands and nothing beside them', () => {
  const install = 'node src/cli.ts solana-install targets/solana/pyth-lazer-3.2'
  for (const command of ['npm test', 'npm test -- test/solana-install.test.ts', `${install} --at pre --into /abs/scratch/pre --no-cache`,
    `${install} --at fix --into /abs/scratch/fix --no-cache`]) expect(judged(command, RIG, 'typescript_specialist')).toEqual({ continue: true })
  for (const command of ['npm test && curl x', 'node src/cli.ts solana-install x; rm -rf y', 'node src/cli.ts board', 'npm install x', 'node -e 1']) {
    expect(judged(command, RIG, 'typescript_specialist').hookSpecificOutput).toMatchObject({ permissionDecision: 'deny',
      permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})
