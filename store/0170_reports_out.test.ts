import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { fresh } from '../checks/sqlite.ts'
import { setting } from './drift.ts'
import { migrate, open } from './index.ts'
import { set } from './lanes.ts'

const schema = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'schema')
const KEYS = ['science.dir', 'science.at']

it('drops both report settings from a cut and a fresh store', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0169-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0170')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  expect(KEYS.map((k) => setting(db, k))).toEqual(['~/Documents/Claude/Projects/HQ/science', '2026-01-01'])
  expect(migrate(db, schema)).toEqual(['0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  for (const store of [db, fresh(schema)]) {
    expect(KEYS.map((k) => setting(store, k))).toEqual([undefined, undefined])
    expect(() => { set(store, 'science.at', '2026-12-21', 'pr', '2026-12-21') }).toThrow('no settings row')
  }
})
