import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { decided, decisions, type Decision } from './decisions.ts'
import { setting } from './drift.ts'
import { migrate, open, type Db } from './index.ts'
import { addPlan, pipeNamed, PlanRow, waiting, type Wait } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const schema = join(root, 'schema')
const job = 'long_job' as Wait

function at0161(): Db {
  const old = mkdtempSync(join(tmpdir(), 'cf-0161-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0162')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  return db
}

const all = (db: Db): Record<string, unknown>[] => db.prepare('SELECT * FROM plans ORDER BY id').all() as Record<string, unknown>[]
const row = (plan: number, wait_reason: Decision['wait_reason']): Decision =>
  ({ plan, step: 0, wait_reason, verb: 'next', why: 'waits on its job', evidence: null, tokens: 0 })

/** A running plan on `research`, for a store cut before 0166 renamed it `fire`. */
function early(db: Db): number {
  return addPlan(db, { pipe_id: Number(pipeNamed(db, 'research')?.id), target_id: null, template: 'research', state: 'running',
    queued_at: '2026-12-01T00:00:00.000Z', step: 0, lane: null, seat: null, origin: null })
}

function seeded(): { db: Db; long: number; night: number } {
  const db = at0161()
  const long = early(db)
  const night = early(db)
  waiting(db, [{ plan: long, why: job }, { plan: night, why: 'file_overlap' }])
  decided(db, row(long, job))
  return { db, long, night }
}

it('clears long_job waits and keeps every other column', () => {
  const { db } = seeded()
  const before = all(db)
  expect(migrate(db, schema)).toEqual(['0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(all(db)).toEqual([{ ...before[0], wait_reason: null }, before[1]])
  expect(migrate(db, schema)).toEqual([])
})

it('refuses long_job in plans and PlanRow', () => {
  const { db, night } = seeded()
  migrate(db, schema)
  expect(() => { waiting(db, [{ plan: night, why: job }]) }).toThrow(/CHECK constraint/)
  expect(() => PlanRow.parse({ ...all(db)[1], wait_reason: job })).toThrow()
})

it('deletes research.long_job_seconds', () => {
  const { db } = seeded()
  expect(setting(db, 'research.long_job_seconds')).toBe('14400')
  migrate(db, schema)
  expect(setting(db, 'research.long_job_seconds')).toBeUndefined()
  expect(setting(fresh(schema), 'research.long_job_seconds')).toBeUndefined()
})

it('reads a past long_job decision back unchanged', () => {
  const { db, long } = seeded()
  migrate(db, schema)
  expect(decisions(db, long)).toEqual([row(long, job)])
})

it('rebuilds plans with both indexes and all three triggers', () => {
  const { db } = seeded()
  migrate(db, schema)
  expect(db.prepare("SELECT type, name FROM sqlite_master WHERE tbl_name = 'plans' AND type IN ('index', 'trigger') ORDER BY name").all())
    .toEqual([
      { type: 'trigger', name: 'plans_comms_retired' },
      { type: 'trigger', name: 'plans_held_on_entry' },
      { type: 'trigger', name: 'plans_held_on_exit' },
      { type: 'trigger', name: 'plans_leave_batch_on_approval' },
      { type: 'index', name: 'plans_one_comms' },
      { type: 'index', name: 'plans_one_per_issue' },
      { type: 'trigger', name: 'plans_research_retired' },
    ])
})
