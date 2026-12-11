import { mkdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { check } from '../../../cli/digests.ts'
import { gate, readOutside } from '../../../providers/claude-agent-sdk/index.ts'
import { admitted } from '../../../providers/kind.ts'
import { packet, refuse } from '../../../runner/index.ts'
import { rules, seat } from '../../../runner/rules.ts'

const root = join(import.meta.dirname, '../../..')

test('D7: the manifest runs uv and writes only .cf/measure', () => {
  expect(seat(root, 'measurer').manifest).toEqual({
    seat: 'measurer', model: 'claude-opus-5-5', effort: 'medium',
    tools: ['Read', 'Grep', 'Glob', 'WebFetch', 'Write', 'Bash(uv run:*)', 'Bash(forge:*)', 'Bash(medusa:*)', 'Bash(go run:*)', 'Bash(cargo build:*)',
      'Bash(cargo run --manifest-path prototypes/mldsa-signer-rs/Cargo.toml:*)', 'Bash(./gradlew installDist:*)', 'Bash(modal run:*)', 'Bash(aws s3:*)', 'Bash(node src/cli.ts:*)', 'Bash(node tools/cleanup-scan/run.ts:*)', 'Bash(node tools/lasair/run.ts:*)', 'Bash(node --import tsx:*)', 'Bash(git worktree add:*)', 'Bash(git submodule update --init:*)',
      'Bash(gh api:*)', 'Bash(gh workflow run:*)', 'Bash(cf research check:*)', 'Bash(time:*)', 'Bash(cat:*)'],
    write_paths: ['.cf/measure'],
  })
})

test('the gate admits modal and only unsigned aws s3 reads', () => {
  const { manifest, prompt } = seat(root, 'measurer')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), true)
  const call = (tool_name: string, tool_input: object) => gate(p, { hook_event_name: 'PreToolUse', tool_name, tool_input } as never)
  const ran = (command: string) => call('Bash', { command })
  const board = 'gh workflow run board.yml --repo caliperforge/fuzz-rig --ref main'
  for (const command of ['modal run scrolllab/modal_app.py --train a=b', 'aws s3 ls s3://vesuvius-challenge-open-data/ --no-sign-request',
    'aws s3 cp s3://b/k .cf/measure/k --no-sign-request', 'gh workflow run scale.yml --repo caliperforge/caliperforge --ref main',
    'gh api repos/caliperforge/caliperforge/actions/runs/1/jobs', 'gh api repos/caliperforge/fuzz-rig/contents/scores/board.md',
    'gh api \'repos/caliperforge/fuzz-rig/contents/scores/board.md?ref=main\' -H \'Accept: application/vnd.github.raw\'',
    ...['ours', 'ours-blind', 'solana-fuzz', 'stub'].flatMap((g) => [`${board} -f generator=${g}`, `${board} -f generator=${g} -f repeats=1`]),
    `${board} -f generator=ours -f repeats=3`]) expect(ran(command)).toEqual({ continue: true })
  expect(call('WebFetch', { url: 'https://modal.com/pricing', prompt: 'prices' })).toEqual({ continue: true })
  for (const command of ['aws s3 ls s3://b/', 'aws iam list-users', 'aws s3 rm s3://b/k --no-sign-request',
    'aws s3 ls s3://b/ --no-sign-request && aws s3 rm s3://b/k', 'aws s3 ls s3://b/ --no-sign-request-x',
    'gh workflow run scale.yml --repo acme/x --ref main', 'gh workflow run scale.yml --repo caliperforge/caliperforge --ref dev',
    'gh api -X POST repos/o/r/issues', 'gh run rerun 1', `${board} -f generator=other`,
    'gh workflow run scale.yml --repo caliperforge/fuzz-rig --ref main -f generator=ours',
    'gh workflow run board.yml --repo caliperforge/caliperforge --ref main -f generator=ours',
    'gh workflow run board.yml --repo caliperforge/fuzz-rig --ref dev -f generator=ours', `${board} -f generator=ours -f x=y`,
    `${board} -F generator=ours`, `${board} -f generator=ours && gh pr comment 1`, `${board} -f generator=ours-blindx`,
    ...['-f repeats=0', '-f repeats=01', '-f repeats=x', '-f repeats=', '-F repeats=1', '-f repeats=1 -f repeats=2', '-f repeats=1 -f x=y',
      '-f repeats=1 && gh pr comment 1'].map((r) => `${board} -f generator=ours ${r}`),
    `${board} -f repeats=1 -f generator=ours`, `${board} -f repeats=1`]) {
    expect(ran(command)).toMatchObject({ continue: true, hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('ruling:seat.tools') as string } })
  }
})

test('the gate admits go run, cargo build and gradlew installDist', () => {
  const { manifest, prompt } = seat(root, 'measurer')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), true)
  const ran = (command: string) => gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  for (const command of ['go run ./cmd/keychain-diff gen --cases cases --seed 1 --count 100 --out out/gen-100',
    'go run ./cmd/keychain-diff run --cases out/gen-100 --out out/run-100', 'cargo build --release --manifest-path adapters/rust/Cargo.toml',
    './gradlew installDist', 'time go run ./cmd/keychain-diff run --cases out/gen-100 --out out/run-100']) expect(ran(command)).toEqual({ continue: true })
  for (const command of ['go build ./...', 'go install x', 'go test ./...', 'cargo install x', 'cargo run', './gradlew publish', 'gradle installDist',
    'cd adapters/rust && cargo build --release', './gradlew installDist && rm -rf out', 'go run . > out/x',
    'time rm -rf out', 'time node scripts/x.ts', 'time go run . > out/x', 'time', 'time time go run .']) {
    expect(ran(command)).toMatchObject({ continue: true, hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('ruling:seat.tools') as string } })
  }
})

test('the gate runs the signer and no signed aws call', () => {
  const { manifest, prompt } = seat(root, 'measurer')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), true)
  const ran = (command: string) => gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  const crate = 'cargo run --manifest-path prototypes/mldsa-signer-rs/Cargo.toml'
  expect(ran(`${crate} --release --bin mldsa-sign -- --help`)).toEqual({ continue: true })
  for (const command of ['aws iam list-users', 'aws kms sign --key-id x --profile cf-pq-spike', 'cargo run --manifest-path adapters/rust/Cargo.toml',
    `${crate} && aws iam list-users`, 'cargo run']) {
    expect(ran(command)).toMatchObject({ continue: true, hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('ruling:seat.tools') as string } })
  }
})

test('the prompt runs the signer with the named credentials', () => {
  const signer = seat(root, 'measurer').prompt.split('\n\n').find((p) => p.includes('mldsa-signer-rs')) ?? ''
  for (const part of ['`cargo run --manifest-path prototypes/mldsa-signer-rs/Cargo.toml …`', '`AWS_PROFILE`', '`GOOGLE_APPLICATION_CREDENTIALS`',
    '`…_KEY_ARN`', '`…_KEY_VERSION`', 'host env file', 'it is not a build', 'unsigned s3 read']) expect(signer).toContain(part)
})

test('the gate runs node --import tsx and cat inside the checkout', () => {
  const { manifest, prompt } = seat(root, 'measurer')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), true)
  const ran = (command: string) => gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  const denied = (reason: unknown) => ({ continue: true, hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: reason } })
  for (const command of ['node --import tsx adapters/ts/adapter.ts', 'cat out/run-100/results.json', 'time node --import tsx adapters/ts/adapter.ts']) {
    expect(ran(command)).toEqual({ continue: true })
  }
  for (const [command, path] of [['cat ~/.ssh/id_rsa', join(homedir(), '.ssh/id_rsa')], ['cat ../x', '../x'], ['cat "../x"', '../x'], ['cat out/x ../y', '../y'],
    ['time cat ../x', '../x']] as const) {
    expect(ran(command)).toMatchObject(denied(readOutside(root, 'Read', { file_path: path })))
  }
  for (const command of ['node', 'node scripts/x.ts', 'cat a > b', 'cat {..,out}/x', 'cat .*/x']) {
    expect(ran(command)).toMatchObject(denied(expect.stringContaining('ruling:seat.tools')))
  }
})

test('runs fuzz-rig\'s CLI and the cleanup scan, no other node', () => {
  const tools = seat(root, 'measurer').manifest.tools
  for (const command of ['node src/cli.ts run --suite suite --workers 4', 'node tools/cleanup-scan/run.ts',
    'node tools/cleanup-scan/run.ts . --db .cf/measure/1/cf.db', 'node tools/cleanup-scan/run.ts --plans .cf/measure/1/cf.db',
    'node tools/lasair/run.ts --topics ampel --ids data/truth.json --since 61000 --budget 20 --out .cf/measure/1']) expect(admitted(tools, command)).toBe(true)
  for (const command of ['node scripts/x.ts', 'node src/cli.ts; rm x', 'node', 'node tools/cleanup-scan/run.ts . --db x > .cf/measure/1/out.txt',
    'node tools/parity/run.ts', 'node tools/lasair/run.ts --budget 20 --out .cf/measure/1 > .cf/measure/1/out.txt',
    'node tools/lasair/run.ts --budget 20 && curl x']) expect(admitted(tools, command)).toBe(false)
})

test('a clone folder fence admits only writes inside it', () => {
  const measure = mkdtempSync(join(tmpdir(), 'cf-measure-'))
  const clone = join(measure, 'plan-1')
  mkdirSync(clone)
  mkdirSync(join(measure, 'plan-2'))
  expect(refuse(clone, [clone], 'out/run.json')).toBeNull()
  expect(refuse(clone, [clone], '../plan-2/run.json')).toMatchObject({ origin_ref: 'seat.write_paths' })
})

test('D2: a write under .cf/measure is admitted', () => {
  const fence = seat(root, 'measurer').manifest.write_paths
  expect(refuse(root, fence, '.cf/measure/suite/test/euler-earn-m01/invariant_Vault.sol')).toBeNull()
})

test('D3: a write outside .cf/measure is refused', () => {
  const fence = seat(root, 'measurer').manifest.write_paths
  for (const path of ['src/EulerEarn.sol', '.cf/draft.md']) expect(refuse(root, fence, path)).toMatchObject({ origin_ref: 'seat.write_paths' })
})

test('D7: the prompt opens with its name and closes on a run fence', () => {
  const prompt = seat(root, 'measurer').prompt
  expect(prompt.startsWith('# measurer\n')).toBe(true)
  for (const part of ['## Citing', '## Quote', '- run:', 'command:', 'commit:', 'quote:', 'claim:', '# HEAD', '.cf/measure/', '- url:', 'fetched_at:',
    '`modal run`', '`aws s3 ls|cp|sync … --no-sign-request`', 'WebFetch', 'in the foreground, or as a long job']) expect(prompt).toContain(part)
})

test('D2: the prompt runs forge and medusa', () => {
  const prompt = seat(root, 'measurer').prompt
  for (const part of ['`uv run`', '`forge`', '`medusa`', '`node src/cli.ts`', 'fuzz-rig', '`~/cf_work/measure/<plan>/`', '`~/cf_work/out-<plan>/`','`node tools/cleanup-scan/run.ts`',
    '`node tools/cleanup-scan/run.ts . --db <copy>`', '`node tools/cleanup-scan/run.ts --plans <copy>`', '`# cf.db`', '`$TMPDIR`',
    '`node tools/lasair/run.ts`', '`LASAIR_LSST_TOKEN`', '`--budget`', '`time <command>`', '`real`', '`node --import tsx <file>`', '`cat <path>`',
    'A hand run\'s exit code and stdout, and text quoted from a file such as\na results file, are copied from these commands\' output']) expect(prompt).toContain(part)
})

test('D3: the prompt answers needs_build for network or writes', () => {
  const prompt = seat(root, 'measurer').prompt
  for (const part of ['## Needs a build', 'outcome: needs_build', 'network', 'outside `.cf/measure/`', '`# Output`', 'never a re-run',
    '`node src/cli.ts install`', '`git submodule update --init --recursive`', '`git worktree add <path> <sha>`']) expect(prompt).toContain(part)
  const needs = prompt.slice(prompt.indexOf('## Needs a build'), prompt.indexOf('## Closing fence'))
  for (const part of ['network', 'the install, the submodule init', '`~/cf_work/measure/<plan>/`, do not count', 'reason:', 'without `reason:` is refused',
    'the git-ignored `out/`, `target/`, `build/` and `.gradle/`']) {
    expect(needs).toContain(part)
  }
  const dispatch = prompt.slice(prompt.indexOf('## Dispatch'), prompt.indexOf('## Long job'))
  for (const part of ['`gh workflow run <workflow> --repo caliperforge/<repo> --ref main`', 'GET only',
    '`gh api \'repos/caliperforge/<repo>/actions/runs?event=workflow_dispatch&branch=main\'`', '`gh api repos/caliperforge/<repo>/actions/runs/<id>/jobs`',
    '`gh api repos/caliperforge/<repo>/actions/jobs/<id>/logs`', '`status` is `completed`', 'Neither command is a build',
    '`gh workflow run board.yml --repo caliperforge/fuzz-rig --ref main -f generator=<ours|ours-blind|solana-fuzz|stub>`', '`-f repeats=<n>`',
    '`gh api \'repos/caliperforge/<repo>/contents/<path>?ref=main\' -H \'Accept: application/vnd.github.raw\'`']) expect(dispatch).toContain(part)
  for (const part of ['modal', 'aws', 'WebFetch', 'page']) expect(needs).not.toContain(part)
})

test('the prompt runs the Anthropic API only within # Ceiling', () => {
  const ceiling = seat(root, 'measurer').prompt.split('\n\n').find((p) => p.includes('`# Ceiling`')) ?? ''
  for (const part of ['Anthropic API', 'runs only when its estimated tokens fit under that number', 'it is not run',
    'quotes the input and output tokens the API reports']) expect(ceiling).toContain(part)
})

test('the measurer checks its draft before handing in', () => {
  const { manifest, prompt } = seat(root, 'measurer')
  expect(admitted(manifest.tools, 'cf research check .cf/measure/draft.md')).toBe(true)
  const checked = prompt.slice(prompt.indexOf('## Check before handing in'), prompt.indexOf('## Closing fence'))
  for (const part of ['## Check before handing in', '`# Before you hand in`', '`cf research check .cf/measure/draft.md`']) expect(checked).toContain(part)
})

test('the prompt answers from # Measured without measuring', () => {
  const measured = seat(root, 'measurer').prompt.split('\n\n').find((p) => p.includes('`# Measured`')) ?? ''
  for (const part of ['`.cf/measure/<plan>/`', '`uv run`', '`forge`', '`medusa`', '`go run`', '`cargo build`', '`cargo run`', '`./gradlew installDist`', '`modal run`',
    '`node tools/cleanup-scan/run.ts`', '`node tools/lasair/run.ts`', '`node --import tsx`', '`time`', 'are refused']) expect(measured).toContain(part)
})

test('the prompt says the go, cargo and gradle runs are no build', () => {
  const built = seat(root, 'measurer').prompt.split('\n\n').find((p) => p.includes('`./gradlew installDist` run')) ?? ''
  for (const part of ['`go run`', '`cargo build --release --manifest-path <dir>/Cargo.toml`', '`out/`', '`target/`', '`build/`', '`.gradle/`',
    'None of these is a build']) expect(built).toContain(part)
})

test('the prompt names a Run command for a job past one call', () => {
  const prompt = seat(root, 'measurer').prompt
  for (const part of ['## Long job', '600 s', '**Run:**', '**Output:**', '`job.log`', '`# Long job`', '`cf bench medusa <checkout> --suite <dir> --workers <n>`',
    '`<checkout>/<dir>/medusa.json`', 'with nothing filtering its output, and stops when it exits non-zero', '`compile_s`', '`fuzz_s`', 'after `compile_s:`',
    'under that folder, or under the checkout\'s git-ignored `out/`']) {
    expect(prompt).toContain(part)
  }
  expect(prompt).not.toContain('--out <path>')
})

test('D7: the digests hold and measurer is a card row', () => {
  expect(check(root, '2026-10-20')).toEqual([])
  expect(rules(root).find((r) => r.id === 'measurer')).toMatchObject({ kind: 'card', path: 'rules/roster/measurer.yaml' })
})
