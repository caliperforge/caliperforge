import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'
import { get } from './lanes.ts'
import { addDiskSpell, addReading, biggest, diskSpell, endDiskSpell, hourly, limits, readingsSince, setLimit, type HealthReading } from './readings.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const db = () => {
  const d = open(':memory:')
  migrate(d, join(root, 'schema'))
  return d
}

const busy = (at: string, value: number): HealthReading => ({ at, reading: 'write_lock_busy', cause: null, value, detail: null })

it('refuses an empty reading or a negative value', () => {
  const d = db()
  expect(d.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'health_readings'").get()).toEqual({ n: 1 })
  expect(() => { addReading(d, { ...busy('2026-12-03T10:00:00.000Z', 1), reading: '' }) }).toThrow(/CHECK/)
  expect(() => { addReading(d, busy('2026-12-03T10:00:00.000Z', -1)) }).toThrow(/CHECK/)
})

it('reads one reading from since on, in at order', () => {
  const d = db()
  const late = { ...busy('2026-12-03T10:02:00.000Z', 2), detail: 'pid 7 node' }
  const at = busy('2026-12-03T10:01:00.000Z', 1.5)
  addReading(d, late)
  addReading(d, busy('2026-12-03T10:00:00.000Z', 1))
  addReading(d, { ...busy('2026-12-03T10:01:30.000Z', 3), reading: 'other', cause: 'x' })
  addReading(d, at)
  expect(readingsSince(d, 'write_lock_busy', '2026-12-03T10:01:00.000Z')).toEqual([at, late])
})

it('refuses a bad limit and replaces a limit set again', () => {
  const d = db()
  const at = '2026-12-03T10:00:00.000Z'
  expect(() => { setLimit(d, 'write_lock_busy', -1, 'issue-1', at) }).toThrow(/at least 0/)
  expect(() => { setLimit(d, 'write_lock_busy', Number('two'), 'issue-1', at) }).toThrow(/at least 0/)
  expect(limits(d)).toEqual([])
  setLimit(d, 'write_lock_busy', 2, 'issue-1', at)
  setLimit(d, 'write_lock_busy', 2.5, 'issue-2', at)
  expect(limits(d)).toEqual([{ reading: 'write_lock_busy', value: 2.5, evidence: 'issue-2' }])
})

it('seeds the free disk floor at 30 GB', () => {
  expect(get(db(), 'host.min_free_disk_gb')).toBe('30')
})

it('opens a disk spell, ends it and refuses a duplicate start', () => {
  const d = db()
  const started = '2026-12-21T10:00:00.000Z'
  expect(diskSpell(d)).toBeUndefined()
  addDiskSpell(d, started)
  expect(diskSpell(d)).toEqual({ started })
  expect(() => { addDiskSpell(d, started) }).toThrow(/UNIQUE/)
  endDiskSpell(d, started, '2026-12-21T10:05:00.000Z')
  expect(diskSpell(d)).toBeUndefined()
})

it('groups readings by hour, reading and cause from since on', () => {
  const d = db()
  addReading(d, busy('2026-12-03T09:59:00.000Z', 7))
  addReading(d, busy('2026-12-03T10:00:00.000Z', 1))
  addReading(d, busy('2026-12-03T10:30:00.000Z', 2))
  addReading(d, { ...busy('2026-12-03T10:40:00.000Z', 3), cause: 'x' })
  addReading(d, busy('2026-12-03T11:00:00.000Z', 0.5))
  expect(hourly(d, '2026-12-03T10:00:00.000Z')).toEqual([
    { hour: '2026-12-03T10', reading: 'write_lock_busy', cause: null, n: 2, seconds: 3, longest: 2 },
    { hour: '2026-12-03T10', reading: 'write_lock_busy', cause: 'x', n: 1, seconds: 3, longest: 3 },
    { hour: '2026-12-03T11', reading: 'write_lock_busy', cause: null, n: 1, seconds: 0.5, longest: 0.5 },
  ])
})

it('keeps the five fullest tables, ties by name, no sqlite_', () => {
  const d = open(':memory:')
  for (const [name, rows] of [['p', 9], ['q', 4], ['r', 4], ['e', 3], ['d', 2], ['a', 2], ['c', 1]] as const) {
    d.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY ${'pqr'.includes(name) ? 'AUTOINCREMENT' : ''})`)
    for (let i = 0; i < rows; i++) d.exec(`INSERT INTO ${name} DEFAULT VALUES`)
  }
  expect(biggest(d)).toEqual([{ name: 'p', rows: 9 }, { name: 'q', rows: 4 }, { name: 'r', rows: 4 }, { name: 'e', rows: 3 },
    { name: 'a', rows: 2 }])
})
