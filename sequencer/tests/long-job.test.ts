import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eventsOf, ofKind } from '../../store/events.ts'
import { holdOf } from '../../store/holds.ts'
import { set } from '../../store/lanes.ts'
import { dropPlan, end, putPlan } from '../../store/plans.ts'
import { readingsSince } from '../../store/readings.ts'
import { free, holder, take } from '../heavy.ts'
import { disk, launched, longJobs } from '../long-job.ts'
import { memory } from '../memory.ts'
import { get, maybe, put } from '../workspace.ts'
import { plan, world, type World } from './world.ts'

const ASK = '# The cap\n\n**Question:** what is the cap?\n**Would be wrong if:** a page names another cap\n**Done when:** a quote names it\n**Measure:** time it\n'

beforeEach(() => {
  vi.spyOn(disk, 'gb').mockReturnValue(60)
  vi.spyOn(memory, 'mb').mockReturnValue(8192)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', dir)
  return dir
}

const researching = (): World => {
  const w = world()
  const { queued_at } = plan(w.db, 1)
  dropPlan(w.db, 1)
  putPlan(w.db, { id: 1, pipe_id: 1, target_id: 1, template: 'research', state: 'queued', queued_at, step: 0, retries: 0 })
  put(w.root, 1, 'ask.md', ASK)
  return w
}

test('an Output under the measure folder is refused', () => {
  const dir = home()
  const w = researching()
  const out = join(dir, 'cf_work/measure/1/job5')
  const refused = { outcome: 'refuse', spans: ['research.long_job'],
    note: `**Output:** ${out} is under ~/cf_work/measure/1/, where the fuzz-rig checkout is cut: use ~/cf_work/out-1/` }
  expect(launched(w.db, w.root, plan(w.db, 1), '**Run:** echo measured\n**Output:** ~/cf_work/measure/1/job5/\n')).toEqual(refused)
  expect(launched(w.db, w.root, plan(w.db, 1), '**Run:** echo measured\n', out)).toEqual(refused)
  expect(existsSync(join(dir, 'cf_work'))).toBe(false)
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([])
})

test('the oldest queued plan starts first when the slot frees', () => {
  const dir = home()
  const w = researching()
  set(w.db, 'research.long_job_seconds', '0', 'ceo', '2026-11-08')
  const { queued_at } = plan(w.db, 1)
  for (const id of [2, 3, 4]) putPlan(w.db, { id, pipe_id: 1, target_id: 1, template: 'research', state: 'queued', queued_at, step: 0, retries: 0 })
  const cwd = mkdtempSync(join(tmpdir(), 'cf-cwd-'))
  for (const [id, command] of [[3, 'sleep 30'], [4, 'echo 4'], [2, 'echo 2'], [1, 'echo 1']] as const) {
    launched(w.db, w.root, plan(w.db, id), `**Run:** ${command}\n`, join(dir, `job${String(id)}`), cwd)
  }
  end(w.db, 4, 'halted', 'ended')
  longJobs(w.db, w.root, new Date())
  const actors = (id: number): string[] => eventsOf(w.db, id, 'long_job').map((e) => e.actor)
  expect([3, 2, 1, 4].map(actors)).toEqual([['started', 'walled'], ['queued', 'started'], ['queued'], ['queued']])
  const { pid } = JSON.parse(get(w.root, 2, 'job.json')) as { pid: number }
  expect(holder()).toMatchObject({ pid, label: 'plan 2: echo 2' })
})

test('a queued job under 50 GB free is held when the slot frees', () => {
  const dir = home()
  const w = researching()
  take('hand', process.pid)
  launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
  free(process.pid)
  vi.spyOn(disk, 'gb').mockReturnValue(40)
  longJobs(w.db, w.root, new Date())
  expect(plan(w.db, 1).state).toBe('blocked_on_ceo')
  expect(holdOf(w.db, 1)).toMatchObject({ held_by: 'coo', held_why: expect.stringContaining('40 GB') as string })
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'held'])
  expect(holder()).toBeNull()
})

test('a long job under the memory floor stays queued, then starts', () => {
  const dir = home()
  const w = researching()
  vi.spyOn(memory, 'mb').mockReturnValue(3000)
  launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
  expect(maybe(w.root, 1, 'queued.json')).not.toBeNull()
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
  expect(plan(w.db, 1)).toMatchObject({ state: 'queued', retries: 0 })
  longJobs(w.db, w.root, new Date())
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued'])
  vi.spyOn(memory, 'mb').mockReturnValue(8192)
  longJobs(w.db, w.root, new Date())
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'started'])
})

test('a queued job records its heavy slot wait once', () => {
  const dir = home()
  const w = researching()
  vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00.000Z'), toFake: ['Date'] })
  try {
    take('hand', process.pid)
    launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
    expect(readingsSince(w.db, 'slot_wait', '')).toEqual([])
    free(process.pid)
    longJobs(w.db, w.root, new Date(Date.now() + 60_000))
    expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'started'])
    free((JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }).pid)
    expect(take('plan 1: echo 1')).toBe(true)
    free(process.pid)
    expect(readingsSince(w.db, 'slot_wait', '')).toEqual([
      { at: '2026-12-04T10:00:00.000Z', reading: 'slot_wait', cause: 'heavy_slot', value: 60, detail: 'plan 1: echo 1' },
    ])
  } finally {
    vi.useRealTimers()
  }
})

test('a wait refused after the tick began records 0 seconds', () => {
  const dir = home()
  const w = researching()
  vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00.000Z'), toFake: ['Date'] })
  try {
    take('hand', process.pid)
    launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
    free(process.pid)
    longJobs(w.db, w.root, new Date(Date.now() - 60_000))
    expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'started'])
    free((JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }).pid)
    expect(readingsSince(w.db, 'slot_wait', '')).toEqual([
      { at: '2026-12-04T10:00:00.000Z', reading: 'slot_wait', cause: 'heavy_slot', value: 0, detail: 'plan 1: echo 1' },
    ])
  } finally {
    vi.useRealTimers()
  }
})

test('a heavy slot with a dead pid is cleared and taken', () => {
  const dir = home()
  const lock = join(dir, 'cf_v2/.cf/heavy.lock')
  mkdirSync(lock, { recursive: true })
  writeFileSync(join(lock, 'pid'), `${String(spawnSync('true').pid)}\n`)
  const w = researching()
  launched(w.db, w.root, plan(w.db, 1), '**Run:** echo measured\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
  const { pid } = JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }
  expect(readFileSync(join(lock, 'pid'), 'utf8')).toBe(`${String(pid)}\n`)
  expect(readFileSync(join(lock, 'label'), 'utf8')).toBe('plan 1: echo measured\n')
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([{ actor: 'started', outcome: 'pass', message: 'echo measured' }])
})

test('take is refused under host.min_free_mb and allowed over it', () => {
  home()
  const w = researching()
  vi.spyOn(memory, 'mb').mockReturnValue(3000)
  expect(take('hand', process.pid, new Date(), undefined, w.db)).toBe(false)
  expect(holder()).toBeNull()
  expect(ofKind(w.db, 'memory_wait')).toHaveLength(1)
  vi.spyOn(memory, 'mb').mockReturnValue(4096)
  expect(take('hand', process.pid, new Date(), undefined, w.db)).toBe(true)
  expect(holder()).toMatchObject({ pid: process.pid, label: 'hand' })
})
