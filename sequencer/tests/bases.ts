import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestProject } from 'vitest/node'

declare module 'vitest' {
  export interface ProvidedContext { bases: string }
}

type Tree = Record<string, string>

const repo = join(import.meta.dirname, '../..')
const WORKFLOW = '.github/workflows/ci.yml'

export const pkg = (scripts: Record<string, string>): string => JSON.stringify({ name: 'x', private: true, scripts })

export const TYPESCRIPT = { 'src/hello.ts': 'export const hello = (): string => "hi"\n' }
export const KOTLIN = { 'kotlin/build.gradle.kts': 'plugins { kotlin("jvm") }\n' }
export const HANDOUT = {
  'src/hello.ts': 'export const hello = (): string => "hi"\n',
  'src/bye.ts': 'export const bye = (): string => "bye"\n',
}

export const TIMEOUT = ' FAIL x.test.ts > a lap\nError: Test timed out in 5000ms.\n'
export const RED = { ...TYPESCRIPT, 'package.json': pkg({ lint: 'node -e "process.stderr.write(\'lint is red\'); process.exit(3)"' }) }
export const GREEN = { ...TYPESCRIPT, 'package.json': pkg({ lint: 'node -e ""', test: 'node -e ""' }) }
export const NAPPING = {
  ...TYPESCRIPT,
  'package.json': pkg({ test: `node -e "process.stderr.write('${TIMEOUT.replaceAll('\n', '\\n')}'); process.exit(1)"` }),
}
export const OOPS = {
  ...TYPESCRIPT,
  'package.json': pkg({ lint: `node -e "process.exit(require('node:fs').readFileSync('src/hello.ts', 'utf8').includes('oops') ? 3 : 0)"` }),
}

const failing = (from: string): Tree => ({
  'src/tests/hello.test.ts': `import { hello } from '${from}'\n\ntest('says hi', () => hello())\n`,
  'package.json': pkg({ test: `node -e "process.stderr.write(' FAIL src/tests/hello.test.ts > says hi\\n'); process.exit(1)"` }),
})
export const BROKEN = { ...TYPESCRIPT, ...failing('../hello.ts') }
export const ORPHANED = { ...HANDOUT, ...failing('../bye.ts') }
export const GREETED = {
  ...GREEN,
  'src/tests/hello.test.ts': "import { expect, test } from 'vitest'\nimport { hello } from '../hello.ts'\n\ntest('greets with hi', () => {\n  expect(hello()).toBe('hi')\n})\n",
}
export const ATELIER ={ ...GREEN, 'AtelierTests/FloorDecisionCardsTests.swift': 'final class FloorDecisionCardsTests: XCTestCase {}\n' }
export const KEYCHAIN = {
  ...TYPESCRIPT,
  'package.json': pkg({ test: 'node -e "require(\'node:fs\').writeFileSync(\'cases/a.json\', String(Math.random()))"' }),
  'cases/a.json': '0',
  'go.mod': 'module github.com/caliperforge/keychain-diff\n',
  'internal/runner/cases_test.go': 'package runner\n',
}
export const SCHEDULED = {
  ...TYPESCRIPT,
  '.github/workflows/weekly.yml': "on:\n  schedule:\n    - cron: '0 6 * * 1'\n  workflow_dispatch:\n",
}

export const MANUAL = { ...TYPESCRIPT, [WORKFLOW]: 'on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n' }
export const TEX = { ...TYPESCRIPT, [WORKFLOW]: "on:\n  pull_request:\n    paths: ['**.tex']\n" }
export const THEIR_RULE = { rule: 'keep it short', scope: ['src/**'] }
export const GREPTILED = { ...TYPESCRIPT, '.greptile/config.json': JSON.stringify({ strictness: 2, rules: [THEIR_RULE] }) }
export const RULED = { ...TYPESCRIPT, '.greptile/rules.md': '- keep it short\n' }
export const TEMPLATED = { ...TYPESCRIPT, '.github/pull_request_template.md': '## Linked issue\n\nFixes #<!-- an accepted issue -->\n\n## Testing\n\n<!-- commands run -->\n' }

export const WORLDS: [Tree, boolean][] = [[TYPESCRIPT, true], [TYPESCRIPT, false], [KOTLIN, true], [HANDOUT, true], [RED, true],
  [MANUAL, false], [TEX, false], [SCHEDULED, false], [GREPTILED, true], [RULED, true], [TEMPLATED, true]]
export const OURS: [Tree, boolean][] = [[TYPESCRIPT, true], [TYPESCRIPT, false], [RED, true], [GREEN, true], [NAPPING, true], [OOPS, true],
  [BROKEN, true], [ORPHANED, true], [ATELIER, true], [SCHEDULED, false], [GREETED, true], [KEYCHAIN, false], [KEYCHAIN, true]]

export function key(kind: 'world' | 'ours', files: Tree, ci: boolean): string {
  const sorted = Object.entries(files).sort(([a], [b]) => a.localeCompare(b))
  return createHash('sha256').update(JSON.stringify([kind, ci, sorted])).digest('hex')
}

export function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

function remotes(base: string, files: Tree, ci: boolean): void {
  if (ci) files = { ...files, [WORKFLOW]: 'on: push\n' }
  const upstream = join(base, 'acme/widget')
  mkdirSync(upstream, { recursive: true })
  git(upstream, ['init', '-q', '-b', 'main'])
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(upstream, path)), { recursive: true })
    writeFileSync(join(upstream, path), body)
  }
  git(upstream, ['add', '-A'])
  git(upstream, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base'])
  git(base, ['clone', '-q', '--no-local', upstream, join(base, 'caliperforge/widget')])
}

function ours(dir: string, files: Tree, ci: boolean): void {
  if (ci) files = { ...files, [WORKFLOW]: 'on: push\n' }
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'main'])
  git(dir, ['config', 'receive.denyCurrentBranch', 'updateInstead'])
  for (const kernel of ['rules', 'seats']) cpSync(join(repo, kernel), join(dir, kernel), { recursive: true })
  cpSync(join(repo, 'rules.seed.sql'), join(dir, 'rules.seed.sql'))
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base'])
}

export function cut(env: NodeJS.ProcessEnv): void {
  if (env.CF_BENCH_LIVE === '1') return
  Object.assign(env, { HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' })
  delete env.GH_TOKEN
}

export default function setup(project: TestProject): () => void {
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'tag.gpgsign', GIT_CONFIG_VALUE_1: 'false',
  })
  cut(process.env)
  const dir = mkdtempSync(join(tmpdir(), 'cf-bases-'))
  for (const [files, ci] of WORLDS) remotes(join(dir, key('world', files, ci)), files, ci)
  for (const [files, ci] of OURS) ours(join(dir, key('ours', files, ci)), files, ci)
  project.provide('bases', dir)
  return () => { rmSync(dir, { recursive: true, force: true }) }
}
