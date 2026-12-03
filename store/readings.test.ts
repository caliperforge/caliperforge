import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'
import { addReading, readingsSince, type HealthReading } from './readings.ts'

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
