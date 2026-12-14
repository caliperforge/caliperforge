import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ofKind } from '../../store/events.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { get } from '../../store/lanes.ts'
import { spell } from '../../store/readings.ts'
import { mechanisms } from '../drift.ts'
import { available, memory, skipped, under } from '../memory.ts'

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
