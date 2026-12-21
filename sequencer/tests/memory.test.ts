import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ofKind } from '../../store/events.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { get } from '../../store/lanes.ts'
import { diskSpell, spell } from '../../store/readings.ts'
import { mechanisms } from '../drift.ts'
import { available, disk, memory, skipped, under } from '../memory.ts'

const repo = join(import.meta.dirname, '../..')

const SAMPLE = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            400000.
Pages inactive:                          200000.
Pages speculative:                         5000.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                          15000.
`

function db(): Db {
  const d = open(':memory:')
  migrate(d, join(repo, 'schema'))
  return d
}

const reads = (...mb: number[]): void => {
  const spy = vi.spyOn(memory, 'mb')
  for (const value of mb) spy.mockReturnValueOnce(value)
}

const free = (...gb: number[]): void => {
  vi.spyOn(memory, 'mb').mockReturnValue(8192)
  const spy = vi.spyOn(disk, 'gb')
  for (const value of gb) spy.mockReturnValueOnce(value)
}

beforeEach(() => { vi.spyOn(disk, 'gb').mockReturnValue(100) })

afterEach(() => { vi.restoreAllMocks() })

it('available counts free, inactive, speculative and purgeable', () => {
  expect(available(SAMPLE)).toBe(3593)
})

it('available throws naming a missing pages line', () => {
  expect(() => available(SAMPLE.replace(/^Pages purgeable:.*\n/m, ''))).toThrow(/Pages purgeable/)
})

it('a spell under the floor logs one event, keeps its lowest', () => {
  const d = db()
  reads(3000, 2500, 3500)
  expect([under(d), under(d), under(d)]).toEqual([true, true, true])
  expect(ofKind(d, 'memory_wait')).toEqual([{ plan: null, kind: 'memory_wait', actor: 'held', outcome: 'refuse',
    message: '3000 MB available, under 4096 MB' }])
  expect(spell(d)?.lowest).toBe(2500)
})

it('a check at the floor ends the spell; the next opens anew', () => {
  const d = db()
  reads(3000, 4096, 2000)
  under(d, new Date('2026-12-07T10:00:00Z'))
  expect(under(d, new Date('2026-12-07T10:05:00Z'))).toBe(false)
  expect(spell(d)).toBeUndefined()
  expect(ofKind(d, 'memory_wait')).toHaveLength(1)
  expect(under(d, new Date('2026-12-07T10:10:00Z'))).toBe(true)
  expect(ofKind(d, 'memory_wait')).toHaveLength(2)
  expect(spell(d)).toEqual({ started: '2026-12-07T10:10:00.000Z', lowest: 2000 })
})

it('a tick under the floor skips with one line, over it runs', () => {
  const low = db()
  reads(3000)
  expect(skipped(low)).toBe('tick skipped: under host.min_free_mb 4096 MB\n')
  expect(ofKind(low, 'memory_wait')).toHaveLength(1)
  const high = db()
  reads(5000)
  expect(skipped(high)).toBeNull()
  expect(ofKind(high, 'memory_wait')).toEqual([])
})

it('host.min_free_mb seeds 4096 and memory_wait is registered', () => {
  expect(get(db(), 'host.min_free_mb')).toBe('4096')
  expect(mechanisms(repo)).toContainEqual(expect.objectContaining({ name: 'memory_wait', switch: { key: 'host.min_free_mb' }, expected: 0 }))
})

it('a spell under the disk floor logs one disk_wait', () => {
  const d = db()
  free(20, 10, 25)
  expect([under(d), under(d), under(d)]).toEqual([true, true, true])
  expect(ofKind(d, 'disk_wait')).toEqual([{ plan: null, kind: 'disk_wait', actor: 'held', outcome: 'refuse',
    message: '20 GB free, under 30 GB' }])
  expect(diskSpell(d)).toBeDefined()
})

it('disk at the floor ends the spell; the next opens anew', () => {
  const d = db()
  free(20, 30, 10)
  under(d, new Date('2026-12-21T10:00:00Z'))
  expect(under(d, new Date('2026-12-21T10:05:00Z'))).toBe(false)
  expect(diskSpell(d)).toBeUndefined()
  expect(ofKind(d, 'disk_wait')).toHaveLength(1)
  expect(under(d, new Date('2026-12-21T10:10:00Z'))).toBe(true)
  expect(ofKind(d, 'disk_wait')).toHaveLength(2)
  expect(diskSpell(d)).toEqual({ started: '2026-12-21T10:10:00.000Z' })
})

it('low disk alone holds the tick with memory over its floor', () => {
  const d = db()
  free(5)
  expect(under(d)).toBe(true)
  expect(ofKind(d, 'memory_wait')).toEqual([])
  expect(spell(d)).toBeUndefined()
})

it('disk_wait is registered on host.min_free_disk_gb', () => {
  expect(mechanisms(repo)).toContainEqual(expect.objectContaining({ name: 'disk_wait', switch: { key: 'host.min_free_disk_gb' }, expected: 0 }))
})
