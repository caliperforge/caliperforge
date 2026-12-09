import { Command } from 'commander'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { registerSession } from '../cf-lanes.ts'
import { fuzzerSection } from '../fuzzer.ts'

vi.mock('../gh.ts', async (importOriginal) => ({ ...await importOriginal<object>(), gh: () => [] }))

const FIXTURES = join(import.meta.dirname, '../../sequencer/tests/fixtures/fuzzer')

const LAST = 'fuzzer: last board 2026-12-08\n' +
  '  install\tdone\t0 targets\t0 rows\t0 tokens\t$0.00\n' +
  '  ours\tstopped_wall\t2 targets\t4 rows\t25000 tokens\t$0.80\tusage window spent\n' +
  '  ours-blind\tdone\t3 targets\t7 rows\t28000 tokens\t$0.90\n' +
  '  solana-fuzz\tfailed\t1 targets\t0 rows\t5000 tokens\t$0.15\tno error line\n' +
  '  board\ttotal\t6 targets\t11 rows\t58000 tokens\t$1.85\n'

afterEach(() => {
  vi.unstubAllEnvs()
})

test('two boards print the last board and a 7-day total', () => {
  expect(fuzzerSection(FIXTURES, new Date('2026-12-09T08:00:00Z')))
    .toBe(`${LAST}  last 7 d\t2 board(s)\t14 targets\t37 rows\t148000 tokens\t$4.65\n`)
})

test('a stopped stage prints its error line', () => {
  expect(fuzzerSection(FIXTURES, new Date('2026-12-09T08:00:00Z'))).toContain('\tstopped_wall\t2 targets\t4 rows\t25000 tokens\t$0.80\tusage window spent\n')
})

test('the 7-day total leaves out a board older than 6 days', () => {
  expect(fuzzerSection(FIXTURES, new Date('2026-12-14T08:00:00Z')))
    .toBe(`${LAST}  last 7 d\t1 board(s)\t6 targets\t11 rows\t58000 tokens\t$1.85\n`)
})

test('no board yet, and a malformed summary is unreadable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-fuzzer-'))
  expect(fuzzerSection(dir, new Date())).toBe('fuzzer: no board yet\n')
  expect(fuzzerSection(join(dir, 'missing'), new Date())).toBe('fuzzer: no board yet\n')
  for (const board of ['board-2026-12-01', 'board-2026-12-02', 'board-2026-12-08']) mkdirSync(join(dir, board))
  writeFileSync(join(dir, 'board-2026-12-01/summary.json'), '{"date": "2026-12-01"}')
  writeFileSync(join(dir, 'board-2026-12-02/summary.json'), 'not json')
  copyFileSync(join(FIXTURES, 'board-2026-12-08/summary.json'), join(dir, 'board-2026-12-08/summary.json'))
  expect(fuzzerSection(dir, new Date('2026-12-09T08:00:00Z'))).toBe(`${LAST}  last 7 d\t1 board(s)\t6 targets\t11 rows\t58000 tokens\t$1.85\n` +
    '  unreadable\tboard-2026-12-01/summary.json\n  unreadable\tboard-2026-12-02/summary.json\n')
})

test('cf brief prints the fuzzer after the brief_writer cost', async () => {
  vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'cf-home-')))
  const db = fresh(join(import.meta.dirname, '../../schema'))
  const printed: string[] = []
  const cf = new Command()
  registerSession(cf, { root: join(import.meta.dirname, '../..'), db: () => db, out: (text: string) => { printed.push(text) } })
  await cf.parseAsync(['brief'], { from: 'user' })
  expect(printed.find((t) => t.startsWith('brief_writer computed cost'))).toMatch(/per landed\nfuzzer: no board yet\n$/)
})
