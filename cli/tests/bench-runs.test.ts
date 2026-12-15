import { Command } from 'commander'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { addSetting } from '../../store/drift.ts'
import type { Db } from '../../store/index.ts'
import { set } from '../../store/lanes.ts'
import { benchRuns, benchSection } from '../bench-runs.ts'
import { registerSession } from '../cf-lanes.ts'

vi.mock('../gh.ts', async (importOriginal) => ({ ...await importOriginal<object>(), gh: () => [] }))

const RUNS = join(import.meta.dirname, 'fixtures/bench-runs')
const SCHEMA = join(import.meta.dirname, '../../schema')
const SECTION = 'bench: last run 2026-12-14\n' +
  '  2026-12-13\tyuzu-m01-fizz\tok\tcaught\tpowered\t1000 tokens\t$1.50\n' +
  '  2026-12-14\teuler-earn-m01-fizz_lean\twalled\t- tokens\t$-\n' +
  '  last 7 d\t2 run(s)\t$1.50\n'

function runs(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-bench-'))
  for (const [folder, body] of Object.entries(files)) {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, 'summary.json'), body)
  }
  return dir
}

function pointed(db: Db, value: string): void {
  addSetting(db, { key: 'bench.runs', value, who: 'ceo', origin_kind: 'ruling', origin_ref: 'test', set_at: '2026-12-15' })
}

async function brief(db: Db): Promise<string[]> {
  const printed: string[] = []
  const cf = new Command()
  registerSession(cf, { root: join(import.meta.dirname, '../..'), db: () => db, out: (text: string) => { printed.push(text) } })
  await cf.parseAsync(['brief'], { from: 'user' })
  return printed
}

afterEach(() => {
  vi.unstubAllEnvs()
})

test('no setting, no folder or no summary has no run yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-bench-'))
  expect(benchSection(undefined)).toBe('bench: no run yet\n')
  expect(benchSection(join(dir, 'missing'))).toBe('bench: no run yet\n')
  expect(benchSection(dir)).toBe('bench: no run yet\n')
  mkdirSync(join(dir, '2026-12-14-yuzu-m01-fizz'))
  expect(benchSection(dir)).toBe('bench: no run yet\n')
})

test('runs in the last 7 days print with their spend', () => {
  expect(benchSection(RUNS)).toBe(SECTION)
})

test('a summary not JSON or not the shape is unreadable', () => {
  const ok = JSON.stringify({ status: 'ok', verdict: 'caught', not_powered: 'fix_calls', tokens: null, cash: 2 })
  const failed = JSON.stringify({ status: 'failed', verdict: null, not_powered: null, tokens: null, cash: null })
  expect(benchSection(runs({ '2026-12-10-a-fizz': ok, '2026-12-11-b-fizz': '{ not json', '2026-12-12-c-fizz': failed }))).toBe(
    'bench: last run 2026-12-10\n  2026-12-10\ta-fizz\tok\tcaught\tfix_calls\t- tokens\t$2.00\n  last 7 d\t1 run(s)\t$2.00\n' +
    '  unreadable\t2026-12-11-b-fizz/summary.json\n  unreadable\t2026-12-12-c-fizz/summary.json\n')
  expect(benchSection(runs({ '2026-12-11-b-fizz': '{ not json', '2026-12-12-c-fizz': failed }))).toBe(
    'bench: no run yet\n  unreadable\t2026-12-11-b-fizz/summary.json\n  unreadable\t2026-12-12-c-fizz/summary.json\n')
})

test('bench.runs takes a path and has no default', () => {
  const db = fresh(SCHEMA)
  expect(benchRuns(db)).toBeUndefined()
  pointed(db, '~/x/runs')
  expect(benchRuns(db)).toBe(join(homedir(), 'x/runs'))
  expect(() => { set(db, 'brief.reads_left', '/tmp', 'ceo', '2026-12-10') }).toThrow(/CHECK constraint failed/)
})

test('cf brief prints the bench section from bench.runs', async () => {
  vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'cf-home-')))
  const unset = await brief(fresh(SCHEMA))
  expect(unset).toContain('bench: no run yet\n')
  const db = fresh(SCHEMA)
  pointed(db, RUNS)
  const printed = await brief(db)
  expect(printed).toContain(SECTION)
  expect([...unset, ...printed].join('').split('\n').some((l) => l.startsWith('bench not_powered'))).toBe(false)
})
