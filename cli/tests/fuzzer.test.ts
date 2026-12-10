import { Command } from 'commander'
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { addSetting } from '../../store/drift.ts'
import { set } from '../../store/lanes.ts'
import { registerSession } from '../cf-lanes.ts'
import { fuzzerSection, runsDir } from '../fuzzer.ts'

vi.mock('../gh.ts', async (importOriginal) => ({ ...await importOriginal<object>(), gh: () => [] }))

const SUMMARY = join(import.meta.dirname, 'fixtures/board-2026-12-10-summary.json')
const SCHEMA = join(import.meta.dirname, '../../schema')
const NOW = new Date('2026-12-10T08:00:00Z')

const LAST = 'fuzzer: last board 2026-12-10\n' +
  '  install\tdone\t0 targets\t0 rows\t0 tokens\t$0.00\n' +
  '  ours\tdone\t38 targets\t45 rows\t14196589 tokens\t$40.64\n' +
  '  ours-blind\tdone\t38 targets\t90 rows\t28174972 tokens\t$70.74\n' +
  '  euler-earn-m01\tgate failed\tgate failed: pair: pre silent, fix silent: expected pre failed, fix passed\n' +
  '  board\ttotal\t42476366 tokens\t$111.71\n'

function boards(...dates: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-fuzzer-'))
  for (const date of dates) {
    mkdirSync(join(dir, `board-${date}`))
    copyFileSync(SUMMARY, join(dir, `board-${date}`, 'summary.json'))
  }
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
})

test('the real board prints its stages, targeted rows and total', () => {
  expect(fuzzerSection(boards('2026-12-10'), NOW)).toBe(`${LAST}  last 7 d\t1 board(s)\t42476366 tokens\t$111.71\n`)
})

test('the 7-day total leaves out a board older than 6 days', () => {
  expect(fuzzerSection(boards('2026-12-02', '2026-12-09', '2026-12-10'), NOW))
    .toBe(`${LAST}  last 7 d\t2 board(s)\t84952732 tokens\t$223.41\n`)
})

test('a summary in the old shape is unreadable', () => {
  expect(fuzzerSection(join(import.meta.dirname, '../../sequencer/tests/fixtures/fuzzer'), NOW))
    .toBe('fuzzer: no board yet\n  unreadable\tboard-2026-12-07/summary.json\n  unreadable\tboard-2026-12-08/summary.json\n')
})

test('an empty or missing folder has no board yet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-fuzzer-'))
  expect(fuzzerSection(dir, NOW)).toBe('fuzzer: no board yet\n')
  expect(fuzzerSection(join(dir, 'missing'), NOW)).toBe('fuzzer: no board yet\n')
})

test('fuzzer.runs takes a path and defaults to the solana board', () => {
  const db = fresh(SCHEMA)
  expect(runsDir(db)).toMatch(/\/cf_work\/board\/solana\/runs$/)
  addSetting(db, { key: 'fuzzer.runs', value: '~/x/runs', who: 'ceo', origin_kind: 'ruling', origin_ref: 'test', set_at: '2026-12-10' })
  expect(runsDir(db)).toBe(join(homedir(), 'x/runs'))
  expect(() => { set(db, 'brief.reads_left', '/tmp', 'ceo', '2026-12-10') }).toThrow(/CHECK constraint failed/)
})

test('cf brief prints the fuzzer after the brief_writer cost', async () => {
  vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'cf-home-')))
  const db = fresh(SCHEMA)
  const printed: string[] = []
  const cf = new Command()
  registerSession(cf, { root: join(import.meta.dirname, '../..'), db: () => db, out: (text: string) => { printed.push(text) } })
  await cf.parseAsync(['brief'], { from: 'user' })
  expect(printed.find((t) => t.startsWith('brief_writer computed cost'))).toMatch(/per landed\nfuzzer: no board yet\n$/)
})
