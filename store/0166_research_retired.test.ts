import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { costSection } from '../cli/brief.ts'
import { addRun, costs, unpriced } from './brief.ts'
import { setting } from './drift.ts'
import { logged } from './events.ts'
import { addRule, migrate, open, type Db } from './index.ts'
import { pipes } from './lanes.ts'
import { pipeNamed, PlanRow, putPlan } from './plans.ts'
import { receipt, slots } from './ticks.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const schema = join(root, 'schema')
const AT = '2026-12-15T00:00:00.000Z'

function seeded(): Db {
  const old = mkdtempSync(join(tmpdir(), 'cf-0165-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0166')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  putPlan(db, { id: 1, pipe_id: Number(pipeNamed(db, 'research')?.id), target_id: null, template: 'research', state: 'done', queued_at: AT,
    step: 2, retries: 0, lane: 'research', seat: 'typescript_specialist', origin: 'https://github.com/caliperforge/caliperforge/issues/1' })
  addRule(db, { id: 'typescript_specialist', kind: 'card', path: 'seats/seat.md', content_hash: 'a'.repeat(64), loaded_at: AT })
  addRun(db, { seat: 'typescript_specialist', at: new Date().toISOString().slice(0, 19).replace('T', ' '), input_tokens: 10,
    cache_write_tokens: 0, cache_read_tokens: 0, output_tokens: 1, plan: 1, step: 2, rule_hash: 'a'.repeat(64), provider: 'claude-agent-sdk',
    model: 'm', effort: 'high', cache_write_1h_tokens: null, seconds: 1, exit: 0, transcript_path: 'r.transcript.jsonl', cost_usd: 0.25 })
  logged(db, { plan: 1, kind: 'filed', actor: 'ceo', outcome: 'pass', message: 'm', pointer: null, run: null }, AT)
  slots(db, receipt(db, { at: AT, hhmm: '18:00', dry: false, pipes: 2, fired: 0, exit: 0, note: 'n' }),
    pipes(db).map((pipe) => ({ pipe, free: 1, startable: 0 })))
  return db
}

const all = (db: Db, table: string): unknown[] => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
const count = (db: Db, sql: string): unknown => db.prepare(sql).pluck().get()

it('renames research to an off fire pipe with no lanes, once', () => {
  const db = seeded()
  const id = pipeNamed(db, 'research')?.id
  expect(migrate(db, schema)).toEqual(['0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(migrate(db, schema)).toEqual([])
  expect(pipeNamed(db, 'fire')?.id).toBe(id)
  for (const store of [db, fresh(schema)]) {
    expect(pipeNamed(store, 'research')).toBeNull()
    expect(pipeNamed(store, 'fire')).toMatchObject({ enabled: 0 })
    expect(count(store, `SELECT count(*) FROM tick_lanes WHERE pipe = ${String(pipeNamed(store, 'fire')?.id)}`)).toBe(0)
    expect(setting(store, 'priority.default.research')).toBeUndefined()
  }
})

it('keeps a past research plan, its run and events', () => {
  const db = seeded()
  const before = ['plans', 'runs', 'events'].map((t) => all(db, t))
  migrate(db, schema)
  expect(['plans', 'runs', 'events'].map((t) => all(db, t))).toEqual(before)
  expect(PlanRow.parse(all(db, 'plans')[0])).toMatchObject({ template: 'research', lane: 'research' })
})

it('refuses a research or long_job insert, admits fire', () => {
  const migrated = seeded()
  migrate(migrated, schema)
  for (const db of [fresh(schema), migrated]) {
    const row = (template: string, wait: string): string => `INSERT INTO plans (pipe_id, template, state, queued_at, wait_reason)
      VALUES (${String(pipeNamed(db, 'fire')?.id)}, '${template}', 'queued', '${AT}', ${wait})`
    expect(() => db.exec(row('research', 'NULL'))).toThrow('research is retired')
    expect(() => db.exec(row('fire', "'long_job'"))).toThrow(/CHECK constraint/)
    db.exec(row('fire', 'NULL'))
    db.exec("UPDATE plans SET template = 'research' WHERE template = 'fire'")
  }
})

it('cf brief prints the run of a past research plan', () => {
  const db = seeded()
  migrate(db, schema)
  expect(costSection(costs(db), unpriced(db))).toContain('claude-agent-sdk/m\t1 run(s)')
})
