import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { migrate, open, type Db } from './index.ts'
import { get, pipes, set } from './lanes.ts'
import { pipeNamed, putPlan } from './plans.ts'
import { receipt, slots } from './ticks.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const schema = join(root, 'schema')
const AT = '2026-12-22T00:00:00.000Z'

function cut(): Db {
  const old = mkdtempSync(join(tmpdir(), 'cf-0170-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0171')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  slots(db, receipt(db, { at: AT, hhmm: '18:00', dry: false, pipes: 2, fired: 0, exit: 0, note: 'n' }),
    pipes(db).map((pipe) => ({ pipe, free: 1, startable: 0 })))
  return db
}

function seeded(): Db {
  const db = cut()
  putPlan(db, { id: 1, pipe_id: Number(pipeNamed(db, 'site')?.id), target_id: null, template: 'pr_path', state: 'running', queued_at: AT,
    step: 3, retries: 1, lane: 'site', seat: 'web_specialist', origin: 'https://github.com/caliperforge/site/issues/1' })
  putPlan(db, { id: 2, pipe_id: Number(pipeNamed(db, 'pr-path')?.id), target_id: null, template: 'pr_path', state: 'queued', queued_at: AT,
    step: 0, retries: 0, lane: 'machine', seat: 'typescript_specialist', origin: 'https://github.com/caliperforge/caliperforge/issues/2' })
  return db
}

const all = (db: Db, sql: string): Record<string, unknown>[] => db.prepare(sql).all() as Record<string, unknown>[]
const count = (db: Db, sql: string): unknown => db.prepare(sql).pluck().get()
const SETTINGS = "SELECT * FROM settings WHERE key <> 'comms.site_dir' ORDER BY key"

it('0171 moves site plans onto a new internal pipe, once', () => {
  const db = seeded()
  const [plans, settings, kept] = [all(db, 'SELECT * FROM plans ORDER BY id'), all(db, SETTINGS), pipes(db).filter((p) => p.name !== 'site')]
  expect(migrate(db, schema)).toEqual(['0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  const internal = pipeNamed(db, 'internal')
  expect(internal).toMatchObject({ enabled: 0, window_start: '07:00', window_end: '22:00', max_concurrent: 1 })
  expect(pipes(db)).toEqual([...kept, internal])
  expect(all(db, 'SELECT * FROM plans ORDER BY id')).toEqual([{ ...plans[0], pipe_id: internal?.id }, plans[1]])
  expect(all(db, SETTINGS)).toEqual(settings)
  expect(count(db, 'SELECT count(*) FROM tick_lanes')).toBe(kept.length)
  expect(migrate(db, schema)).toEqual([])
})

it('0171 adds no internal pipe when no plan sits on site', () => {
  const db = cut()
  migrate(db, schema)
  for (const store of [db, fresh(schema)]) expect(pipeNamed(store, 'internal')).toBeNull()
})

it('fresh and migrated stores: no site pipe, no comms.site_dir', () => {
  const migrated = seeded()
  migrate(migrated, schema)
  for (const db of [fresh(schema), migrated]) {
    expect(pipeNamed(db, 'site')).toBeNull()
    expect(count(db, 'SELECT count(*) FROM plans WHERE pipe_id NOT IN (SELECT id FROM pipes)')).toBe(0)
    expect(count(db, 'SELECT count(*) FROM tick_lanes WHERE pipe NOT IN (SELECT id FROM pipes)')).toBe(0)
    expect(() => get(db, 'comms.site_dir')).toThrow('no settings row "comms.site_dir"')
    expect(() => db.exec(`INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at)
      VALUES ('comms.site_dir', '/tmp/site', 'ceo', 'ruling', 'r', '2026-12-22')`)).toThrow('CHECK constraint failed')
    set(db, 'hq.path', '/tmp/hq', 'ceo', '2026-12-22')
    expect(get(db, 'hq.path')).toBe('/tmp/hq')
  }
})
