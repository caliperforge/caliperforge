import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { record } from './bench.ts'
import { migrate, open, type Db } from './index.ts'
import { pipes } from './lanes.ts'
import { pipeNamed, putPlan } from './plans.ts'
import { receipt, slots } from './ticks.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const schema = join(root, 'schema')
const AT = '2026-12-01T00:00:00.000Z'

function cut(below: string): string {
  const dir = mkdtempSync(join(tmpdir(), `cf-${below}-`))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < below)) copyFileSync(join(schema, file), join(dir, file))
  return dir
}

function seeded(): Db {
  const db = open(':memory:')
  migrate(db, cut('0164'))
  const refuzz = Number(pipeNamed(db, 'refuzz')?.id)
  putPlan(db, { id: 1, pipe_id: refuzz, target_id: null, template: 'research', state: 'running', queued_at: AT, step: 0, retries: 0 })
  putPlan(db, { id: 2, pipe_id: refuzz, target_id: null, template: 'bench', state: 'done', queued_at: AT, step: 4, retries: 0 })
  record(db, { plan: 2, target: 't', generator: 'g', catches: 1, false_positives: 0, untested: 2, tokens: 10, seconds: 5, x_ray: 1,
    pre_fix_calls: null, fix_calls: null, not_powered: null, gross_usd: 1.5, net_usd: 0.5 })
  slots(db, receipt(db, { at: AT, hhmm: '18:00', dry: false, pipes: 2, fired: 0, exit: 0, note: 'n' }),
    pipes(db).map((pipe) => ({ pipe, free: 1, startable: 0 })))
  return db
}

const all = (db: Db, table: string): Record<string, unknown>[] => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[]
const count = (db: Db, sql: string): unknown => db.prepare(sql).pluck().get()

it('0164 moves refuzz plans to research and drops it, once', () => {
  const db = seeded()
  const research = pipeNamed(db, 'research')?.id
  const [plans, scores, kept] = [all(db, 'plans'), all(db, 'bench_scorecard'), pipes(db).filter((p) => p.name !== 'refuzz')]
  const to = cut('0165')
  expect(migrate(db, to)).toEqual(['0164_refuzz_retired.sql'])
  expect(all(db, 'plans')).toEqual(plans.map((p) => ({ ...p, pipe_id: research })))
  expect(all(db, 'bench_scorecard')).toEqual(scores)
  expect(pipes(db)).toEqual(kept)
  expect(count(db, 'SELECT count(*) FROM tick_lanes WHERE pipe NOT IN (SELECT id FROM pipes)')).toBe(0)
  expect(count(db, 'SELECT count(*) FROM tick_lanes')).toBe(kept.length)
  expect(migrate(db, to)).toEqual([])
})

it('fresh and migrated stores: no refuzz, no orphan plan', () => {
  const migrated = seeded()
  migrate(migrated, schema)
  for (const db of [fresh(schema), migrated]) {
    expect(pipeNamed(db, 'refuzz')).toBeNull()
    expect(count(db, 'SELECT count(*) FROM plans WHERE pipe_id NOT IN (SELECT id FROM pipes)')).toBe(0)
  }
})
