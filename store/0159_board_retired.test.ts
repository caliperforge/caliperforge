import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { setting } from './drift.ts'
import { migrate, open, type Db } from './index.ts'
import { dropPipes, pipeNamed } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function before(): Db {
  const old = mkdtempSync(join(tmpdir(), 'cf-0158-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0159')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const d = open(':memory:')
  migrate(d, old)
  return d
}

it('a fresh store has no board setting and refuzz off', () => {
  const d = open(':memory:')
  migrate(d, join(root, 'schema'))
  expect(setting(d, 'board.weekly')).toBeUndefined()
  expect(pipeNamed(d, 'refuzz')).toMatchObject({ enabled: 0, window_start: '22:00', window_end: '06:00', max_concurrent: 1 })
})

it('0159 deletes board.weekly and turns refuzz off, once', () => {
  const d = before()
  expect(setting(d, 'board.weekly')).toBe('1')
  expect(pipeNamed(d, 'refuzz')?.enabled).toBe(1)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql'])
  expect(setting(d, 'board.weekly')).toBeUndefined()
  expect(pipeNamed(d, 'refuzz')?.enabled).toBe(0)
  expect(migrate(d, join(root, 'schema'))).toEqual([])
})

it('0159 inserts no refuzz row where there is none', () => {
  const d = before()
  dropPipes(d, ['refuzz'])
  migrate(d, join(root, 'schema'))
  expect(pipeNamed(d, 'refuzz')).toBeNull()
})
