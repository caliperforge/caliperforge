import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { pointers } from '../../store/events.ts'
import type { Db } from '../../store/index.ts'
import { addReading, setLimit } from '../../store/readings.ts'
import { breached } from '../breach.ts'
import { SELF } from '../workspace.ts'

const schema = join(import.meta.dirname, '../../schema')
const NOW = new Date('2026-12-03T18:00:00Z')
const URL = 'https://github.com/caliperforge/caliperforge/issues/'

let db: Db
let filed: [string, string, string, string[]][] = []

const file = (repo: string, title: string, body: string, labels: string[]): string => {
  filed.push([repo, title, body, labels])
  return `${URL}${String(900 + filed.length)}`
}

const busy = (at: string, value: number, cause: string | null = null): void => {
  addReading(db, { at, reading: 'write_lock_busy', cause, value, detail: 'pid 7 node' })
}

beforeEach(() => {
  db = fresh(schema)
  filed = []
})

test('files one P1 ticket for two breaches on one day', () => {
  setLimit(db, 'write_lock_busy', 2, 'issue-2271', '2026-12-01T00:00:00.000Z')
  busy('2026-12-03T10:00:00.000Z', 3)
  expect(breached(db, NOW, file)).toEqual([`${URL}901`])
  busy('2026-12-03T11:00:00.000Z', 4)
  expect(breached(db, NOW, file)).toEqual([])
  expect(filed).toHaveLength(1)
  const [repo, , body, labels] = filed[0] ?? []
  expect(repo).toBe(SELF)
  expect(labels).toEqual(['lane:machine', 'P1'])
  expect(body).toMatch(/worst 3 against 2/)
  expect(body).toMatch(/issue-2271/)
})

test('files nothing with no limit set', () => {
  busy('2026-12-03T10:00:00.000Z', 1000)
  expect(breached(db, NOW, file)).toEqual([])
  expect(filed).toEqual([])
  expect(pointers(db, 'health_limit')).toEqual([])
})

test('equal files nothing; next day and each cause file again', () => {
  setLimit(db, 'write_lock_busy', 2, 'issue-2271', '2026-12-01T00:00:00.000Z')
  busy('2026-12-03T10:00:00.000Z', 2)
  expect(breached(db, NOW, file)).toEqual([])
  busy('2026-12-03T11:00:00.000Z', 3, 'tick')
  busy('2026-12-03T12:00:00.000Z', 3, 'probe')
  expect(breached(db, NOW, file)).toHaveLength(2)
  busy('2026-12-04T10:00:00.000Z', 3, 'tick')
  expect(breached(db, new Date('2026-12-04T18:00:00Z'), file)).toHaveLength(1)
  expect(pointers(db, 'health_limit')).toEqual(['write_lock_busy:tick:2026-12-03',
    'write_lock_busy:probe:2026-12-03', 'write_lock_busy:tick:2026-12-04'])
})

test('a throwing file logs nothing, so the next call files', () => {
  setLimit(db, 'write_lock_busy', 2, 'issue-2271', '2026-12-01T00:00:00.000Z')
  busy('2026-12-03T10:00:00.000Z', 3)
  expect(() => breached(db, NOW, () => { throw new Error('gh down') })).toThrow(/gh down/)
  expect(pointers(db, 'health_limit')).toEqual([])
  expect(breached(db, NOW, file)).toEqual([`${URL}901`])
})
