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

it('turns a switched-off scratch prune back on, once', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0167-'))
  for (const file of readdirSync(schema).filter((f) => f.endsWith('.sql') && f < '0168')) copyFileSync(join(schema, file), join(old, file))
  const db = open(':memory:')
  migrate(db, old)
  set(db, 'scratch.prune', '0', 'ceo', '2026-12-20')
  expect(migrate(db, schema)).toEqual(['0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(setting(db, 'scratch.prune')).toBe('1')
  expect(setting(fresh(schema), 'scratch.prune')).toBe('1')
})
