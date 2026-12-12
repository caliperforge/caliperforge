import { Command } from 'commander'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { addSetting } from '../../store/drift.ts'
import { set } from '../../store/lanes.ts'
import { registerSession } from '../cf-lanes.ts'
import { paydeskRuns, paydeskSection } from '../paydesk-runs.ts'

vi.mock('../gh.ts', async (importOriginal) => ({ ...await importOriginal<object>(), gh: () => [] }))

const RUNS = join(import.meta.dirname, 'fixtures/paydesk-runs')
const SCHEMA = join(import.meta.dirname, '../../schema')

function runs(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-paydesk-'))
  for (const [date, body] of Object.entries(files)) {
    mkdirSync(join(dir, date))
    writeFileSync(join(dir, date, 'summary.json'), body)
  }
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
})

test('the newest run prints its live and error lines', () => {
  expect(paydeskSection(RUNS)).toBe('pay desk: last run 2026-12-07\tfailed\n' +
    '  live\t2 newly failing, 0 newly passing, 1 gone\n' +
    '  error\tno attest config at /desk/.cf/attest/config.json\n')
})

test('a run with counts prints the attest line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-paydesk-'))
  mkdirSync(join(dir, '2026-11-30'))
  copyFileSync(join(RUNS, '2026-11-30/summary.json'), join(dir, '2026-11-30/summary.json'))
  expect(paydeskSection(dir)).toBe('pay desk: last run 2026-11-30\tok\n' +
    '  live\t1 newly failing, 2 newly passing, 0 gone\n' +
    '  attest\t4 attested, 2 renewed, 1 closed, 3 skipped, 0 failed\n')
})

test('no setting, no folder or no summary has no run yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-paydesk-'))
  expect(paydeskSection(undefined)).toBe('pay desk: no run yet\n')
  expect(paydeskSection(join(dir, 'missing'))).toBe('pay desk: no run yet\n')
  expect(paydeskSection(dir)).toBe('pay desk: no run yet\n')
  mkdirSync(join(dir, '2026-12-14'))
  expect(paydeskSection(dir)).toBe('pay desk: no run yet\n')
})

test('a newest summary not JSON or not the shape is unreadable', () => {
  const ok = JSON.stringify({ job: 'live', date: '2026-11-30', status: 'ok', counts: null, changes: null, error: null })
  const unstatused = JSON.stringify({ job: 'live', date: '2026-12-07', counts: null, changes: null, error: null })
  expect(paydeskSection(runs({ '2026-11-30': ok, '2026-12-07': '{ not json' }))).toBe('pay desk: 2026-12-07/summary.json unreadable\n')
  expect(paydeskSection(runs({ '2026-11-30': ok, '2026-12-07': unstatused }))).toBe('pay desk: 2026-12-07/summary.json unreadable\n')
})

test('paydesk.runs takes a path and has no default', () => {
  const db = fresh(SCHEMA)
  expect(paydeskRuns(db)).toBeUndefined()
  addSetting(db, { key: 'paydesk.runs', value: '~/x/runs', who: 'ceo', origin_kind: 'ruling', origin_ref: 'test', set_at: '2026-12-10' })
  expect(paydeskRuns(db)).toBe(join(homedir(), 'x/runs'))
  expect(() => { set(db, 'brief.reads_left', '/tmp', 'ceo', '2026-12-10') }).toThrow(/CHECK constraint failed/)
})

test('cf brief prints the pay desk section', async () => {
  vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'cf-home-')))
  const db = fresh(SCHEMA)
  const printed: string[] = []
  const cf = new Command()
  registerSession(cf, { root: join(import.meta.dirname, '../..'), db: () => db, out: (text: string) => { printed.push(text) } })
  await cf.parseAsync(['brief'], { from: 'user' })
  expect(printed.some((t) => t.startsWith('pay desk: no run yet\n'))).toBe(true)
})
