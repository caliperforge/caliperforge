import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseDocument } from 'yaml'
import { workflows } from '../push.ts'
import { dispatchable, fired } from '../triggers.ts'

const SCHEDULE = "on:\n  schedule:\n    - cron: '0 6 * * 1'\n  workflow_dispatch:\n"

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-workflows-'))
  mkdirSync(join(dir, '.github/workflows'), { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, '.github/workflows', name), body)
  return dir
}

test('D2 a push or pull_request workflow is waited on in any form', () => {
  expect(workflows(tree({ 'ci.yml': 'on: push\n' }))).toBe(true)
  expect(workflows(tree({ 'ci.yml': 'on: [pull_request, workflow_dispatch]\n' }))).toBe(true)
  expect(workflows(tree({ 'ci.yml': 'on:\n  push:\n    branches: [main]\n' }))).toBe(true)
})

test('D2 a tree of only scheduled or manual workflows is not', () => {
  expect(workflows(tree({ 'weekly.yml': SCHEDULE, 'manual.yaml': 'on: workflow_dispatch\n' }))).toBe(false)
})

test('D3 push beside schedule, or a bad yml, is still waited on', () => {
  expect(workflows(tree({ 'ci.yml': `${SCHEDULE}  push:\n` }))).toBe(true)
  expect(workflows(tree({ 'weekly.yml': SCHEDULE, 'broken.yml': 'on: [push\n' }))).toBe(true)
})

test('a workflow whose on is an unresolved alias is waited on', () => {
  expect(workflows(tree({ 'weekly.yml': SCHEDULE, 'alias.yml': 'on: *missing\n' }))).toBe(true)
})

const HELLO = ['src/hello.ts', 'greptile.json']

test('D1 no push or pull request filter takes the branch', () => {
  expect(fired(tree({ 'ci.yml': 'on:\n  push:\n    branches: [main]\n' }), 'x-next', 'main', HELLO)).toBe(false)
  expect(fired(tree({ 'ci.yml': "on:\n  pull_request:\n    paths: ['**.tex']\n" }), 'x-next', 'main', HELLO)).toBe(false)
  expect(fired(tree({ 'ci.yml': "on:\n  push:\n    paths-ignore: ['src/**', '*.json']\n" }), 'x-next', 'main', HELLO)).toBe(false)
  expect(fired(tree({ 'ci.yml': "on:\n  push:\n    tags: ['v*']\n" }), 'x-next', 'main', HELLO)).toBe(false)
})

test('D1 a bare push, a matched path or a bad yml fires', () => {
  expect(fired(tree({ 'ci.yml': 'on: push\n' }), 'x-next', 'main', HELLO)).toBe(true)
  expect(fired(tree({ 'ci.yml': "on:\n  pull_request:\n    paths: ['**.tex']\n" }), 'x-next', 'main', ['docs/a.tex'])).toBe(true)
  expect(fired(tree({ 'ci.yml': 'on:\n  push:\n    branches: [main]\n', 'broken.yml': 'on: [push\n' }), 'x-next', 'main', HELLO)).toBe(true)
})

test('a pull_request branch filter is matched against the base', () => {
  const both = tree({ 'ci.yml': 'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n' })
  expect(fired(both, 'x-next', 'feat/pqc-signers', HELLO)).toBe(false)
  expect(fired(both, 'x-next', 'main', HELLO)).toBe(true)
  const ignoring = tree({ 'ci.yml': "on:\n  pull_request:\n    branches-ignore: ['feat/**']\n" })
  expect(fired(ignoring, 'x-next', 'feat/pqc-signers', HELLO)).toBe(false)
  expect(fired(ignoring, 'x-next', 'main', HELLO)).toBe(true)
  expect(fired(tree({ 'ci.yml': 'on: pull_request\n' }), 'x-next', 'feat/pqc-signers', HELLO)).toBe(true)
})

const repoRoot = join(import.meta.dirname, '../..')

test('D1 D3 our ci frees disk before the exact test step', () => {
  const ci = parseDocument(readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8'))
    .toJS() as { jobs: { check: { steps: { run?: string }[] } } }
  const runs = ci.jobs.check.steps.map(step => step.run)
  const disk = runs.findIndex(run => run?.startsWith('sudo rm -rf /usr/share/dotnet'))
  expect(disk).toBeGreaterThan(-1)
  expect(disk).toBeLessThan(runs.indexOf('npm run test'))
})

test('our ci cancels a branch\'s older run, never main\'s', () => {
  const ci = parseDocument(readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8')).toJS() as { concurrency: unknown }
  expect(ci.concurrency).toEqual({
    group: "ci-${{ github.ref == 'refs/heads/main' && github.sha || github.ref }}",
    'cancel-in-progress': "${{ github.ref != 'refs/heads/main' }}",
  })
})

test('D2 our own ci still fires on a push of any branch', () => {
  expect(fired(repoRoot, 'x-next', 'main', ['src/a.ts'])).toBe(true)
  expect(workflows(repoRoot)).toBe(true)
})

test('dispatchable names push or pull request files with dispatch', () => {
  expect(dispatchable(tree({
    'ci.yml': 'on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n',
    'pr.yaml': 'on: [pull_request, workflow_dispatch]\n',
    'weekly.yml': SCHEDULE,
    'lint.yml': 'on: push\n',
    'broken.yml': 'on: [push\n',
  })).sort()).toEqual(['ci.yml', 'pr.yaml'])
})
