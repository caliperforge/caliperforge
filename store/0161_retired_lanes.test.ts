import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { migrate, open, type Db } from './index.ts'
import { pipes } from './lanes.ts'
import { PlanRow } from './plans.ts'
import { receipt, slots } from './ticks.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const schema = join(root, 'schema')
const RETIRED = ['uniswap', 'bio', 'scrolls']
const GONE = [...RETIRED, 'p3-slice']

function at0160(): Db {
  const old = mkdtempSync(join(tmpdir(), 'cf-0160-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0161')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  db.prepare("INSERT INTO pipes (name, enabled, window_start, window_end, max_concurrent) VALUES ('p3-slice', 1, '00:00', '23:59', 1)").run()
  return db
}

const id = (db: Db, name: string): number => (db.prepare('SELECT id FROM pipes WHERE name = ?').get(name) as { id: number }).id
const names = (db: Db): string[] => pipes(db).map((p) => p.name)
const all = (db: Db): Record<string, unknown>[] => db.prepare('SELECT * FROM plans ORDER BY id').all() as Record<string, unknown>[]
const issue = (repo: string, n: number): string => `https://github.com/caliperforge/${repo}/issues/${String(n)}`

function plan(db: Db, pipe: string, lane: string | null, state: string, n: number, held: string | null = null): void {
  db.prepare(`INSERT INTO plans (pipe_id, template, state, queued_at, priority, lane, seat, origin, title, held_by, held_why, held_until)
    VALUES (?, ?, ?, '2026-12-01', 1, ?, ?, ?, ?, ?, ?, ?)`).run(id(db, pipe), lane === null ? 'bench' : 'pr_path', state, lane,
    lane === null ? null : 'python_specialist', lane === null ? null : issue(lane, n), `t${String(n)}`, held, held, held === null ? null : '2026-12-20')
}

function seeded(): Db {
  const db = at0160()
  plan(db, 'uniswap', 'uniswap', 'blocked_on_ceo', 1, 'ceo')
  plan(db, 'bio', 'bio', 'done', 2)
  plan(db, 'scrolls', 'scrolls', 'running', 3)
  plan(db, 'p3-slice', null, 'queued', 4)
  plan(db, 'rubin', 'rubin', 'queued', 5)
  plan(db, 'pr-path', 'scrolls', 'halted', 6)
  slots(db, receipt(db, { at: '2026-12-01T00:00:00Z', hhmm: '18:00', dry: false, pipes: 2, fired: 0, exit: 0, note: 'n' }),
    pipes(db).map((pipe) => ({ pipe, free: 1, startable: 0 })))
  return db
}

it('drops the four pipes from fresh and migrated stores', () => {
  const db = seeded()
  expect(names(db)).toEqual(expect.arrayContaining(GONE))
  const kept = pipes(db).filter((p) => ![...GONE, 'refuzz', 'site'].includes(p.name))
  expect(migrate(db, schema)).toEqual(['0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(pipes(db)).toEqual(kept.map((p) => (p.name === 'research' ? { ...p, name: 'fire', enabled: 0 }
    : p.name === 'comms' ? { ...p, enabled: 0 } : p)))
  expect(names(fresh(schema)).filter((n) => GONE.includes(n))).toEqual([])
})

it('keeps every plan, moves retired ones to machine on pr-path', () => {
  const db = seeded()
  const before = all(db)
  migrate(db, schema)
  const moved = { lane: 'machine', pipe_id: id(db, 'pr-path') }
  const cleared = { held_by: null, held_why: null, held_until: null }
  expect(all(db)).toEqual([
    { ...before[0], ...moved, ...cleared, state: 'refused' },
    { ...before[1], ...moved },
    { ...before[2], ...moved, state: 'refused' },
    { ...before[3], pipe_id: id(db, 'pr-path'), state: 'refused' },
    before[4],
    { ...before[5], lane: 'machine', state: 'refused' },
  ])
})

it('refuses the retired lanes in plans and PlanRow', () => {
  const db = seeded()
  migrate(db, schema)
  const row = PlanRow.parse(all(db)[4])
  for (const lane of RETIRED) {
    expect(() => { plan(db, 'rubin', lane, 'queued', 9) }).toThrow(/CHECK constraint/)
    expect(() => PlanRow.parse({ ...row, lane })).toThrow()
  }
})

it('leaves no tick_lanes row on a deleted pipe', () => {
  const db = seeded()
  migrate(db, schema)
  expect(db.prepare('SELECT count(*) FROM tick_lanes WHERE pipe NOT IN (SELECT id FROM pipes)').pluck().get()).toBe(0)
  expect(db.prepare('SELECT count(*) FROM tick_lanes').pluck().get()).toBe(pipes(db).filter((p) => p.name !== 'fire').length)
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
