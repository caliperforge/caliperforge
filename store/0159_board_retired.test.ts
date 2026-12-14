import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { setting } from './drift.ts'
import { migrate, open, type Db } from './index.ts'
import { dropPipes, pipeNamed } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function cut(version: string): string {
  const old = mkdtempSync(join(tmpdir(), `cf-${version}-`))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < version)) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  return old
}

function before(): Db {
  const d = open(':memory:')
  migrate(d, cut('0159'))
  return d
}

it('a fresh store has no board setting and no refuzz', () => {
  const d = open(':memory:')
  migrate(d, join(root, 'schema'))
  expect(setting(d, 'board.weekly')).toBeUndefined()
  expect(pipeNamed(d, 'refuzz')).toBeNull()
})

it('0159 deletes board.weekly and turns refuzz off, once', () => {
  const d = before()
  const latest = cut('0164')
  expect(setting(d, 'board.weekly')).toBe('1')
  expect(pipeNamed(d, 'refuzz')?.enabled).toBe(1)
  expect(migrate(d, latest)).toEqual(['0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql'])
  expect(setting(d, 'board.weekly')).toBeUndefined()
  expect(pipeNamed(d, 'refuzz')?.enabled).toBe(0)
  expect(migrate(d, latest)).toEqual([])
})

it('0159 inserts no refuzz row where there is none', () => {
  const d = before()
  dropPipes(d, ['refuzz'])
  migrate(d, join(root, 'schema'))
  expect(pipeNamed(d, 'refuzz')).toBeNull()
})
