import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { logged } from './events.ts'
import { migrate, open, type Db } from './index.ts'
import { get } from './lanes.ts'
import { pipeNamed } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const schema = join(root, 'schema')
const AT = '2026-12-21T00:00:00.000Z'

function seeded(): Db {
  const old = mkdtempSync(join(tmpdir(), 'cf-0168-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0169')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  db.exec(`INSERT INTO plans (id, pipe_id, template, state, queued_at, title)
    VALUES (1, ${String(pipeNamed(db, 'comms')?.id)}, 'comms', 'done', '${AT}', 'daily 2026-12-20')`)
  logged(db, { plan: 1, kind: 'filed', actor: 'daily clock', outcome: 'pass', message: '2026-12-20', pointer: null, run: null }, AT)
  return db
}

const all = (db: Db, table: string): unknown[] => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()

it('turns comms off, drops story_dir, keeps past comms rows', () => {
  const db = seeded()
  const before = ['plans', 'events'].map((t) => all(db, t))
  expect(migrate(db, schema)).toEqual(['0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(['plans', 'events'].map((t) => all(db, t))).toEqual(before)
  for (const store of [db, fresh(schema)]) {
    expect(pipeNamed(store, 'comms')).toMatchObject({ enabled: 0 })
    expect(() => get(store, 'comms.story_dir')).toThrow('no settings row "comms.story_dir"')
  }
})

it('refuses a comms insert, admits fire', () => {
  const migrated = seeded()
  migrate(migrated, schema)
  for (const db of [fresh(schema), migrated]) {
    const row = (template: string): string => `INSERT INTO plans (pipe_id, template, state, queued_at)
      VALUES (${String(pipeNamed(db, 'fire')?.id)}, '${template}', 'queued', '${AT}')`
    expect(() => db.exec(row('comms'))).toThrow('comms is retired')
    db.exec(row('fire'))
    db.exec("UPDATE plans SET template = 'comms' WHERE template = 'fire'")
  }
})
