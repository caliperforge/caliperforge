import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { setting } from '../../store/drift.ts'
import { kindsOf } from '../../store/events.ts'
import { LANE, set } from '../../store/lanes.ts'
import { lanePipe } from '../../store/origins.ts'
import { addPlan, allPlans, briefed, dropPlan, end, pipeNamed, titles } from '../../store/plans.ts'
import { unasked } from '../../templates/asked.ts'
import { rig } from '../../templates/rig.ts'
import { board } from '../board.ts'
import { tick } from '../index.ts'
import { maybe } from '../workspace.ts'
import { stub, world, type World } from './world.ts'

const SUNDAY = new Date('2026-12-07T04:00:00Z')

function clocked(on = '1'): World {
  const w = world()
  dropPlan(w.db, 1)
  set(w.db, 'tick.zone_offset_minutes', '-360', 'ceo', '2026-10-01')
  set(w.db, 'board.weekly', on, 'ceo', '2026-11-30')
  return w
}

function research(w: World, title: string): number {
  lanePipe(w.db, LANE.research.pipe)
  const pipe = pipeNamed(w.db, LANE.research.pipe)
  if (pipe === null) throw new Error('no research pipe')
  const plan = addPlan(w.db, { pipe_id: pipe.id, target_id: null, template: 'research', state: 'queued', queued_at: '2026-12-03T04:00:00Z',
    lane: null, seat: LANE.research.seat, origin: null, step: 0 })
  briefed(w.db, plan, { title, what: null, why: null, ends: null })
  return plan
}

test('Sunday 22:00 files one research plan on the research pipe', () => {
  const w = clocked()
  board(w.db, w.root, SUNDAY)
  const plans = allPlans(w.db)
  expect(plans).toHaveLength(1)
  expect(plans[0]).toMatchObject({ template: 'research', lane: null, origin: null, pipe_id: pipeNamed(w.db, 'research')?.id })
  expect(titles(w.db, 'research')).toEqual(['solana board 2026-12-06'])
  expect(kindsOf(w.db, plans[0]?.id ?? 0)).toEqual([{ kind: 'filed', outcome: 'pass' }])
})

test('a second call the same night files nothing', () => {
  const w = clocked()
  board(w.db, w.root, SUNDAY)
  board(w.db, w.root, new Date('2026-12-07T05:30:00Z'))
  expect(allPlans(w.db)).toHaveLength(1)
})

test('an open earlier board holds the Sunday board until it ends', () => {
  const w = clocked()
  const open = research(w, 'solana board 2026-12-02')
  board(w.db, w.root, SUNDAY)
  expect(titles(w.db, 'research')).toEqual(['solana board 2026-12-02'])
  end(w.db, open, 'done')
  board(w.db, w.root, SUNDAY)
  expect(titles(w.db, 'research')).toEqual(['solana board 2026-12-02', 'solana board 2026-12-06'])
})

test('a research plan that is not a board does not hold it', () => {
  const w = clocked()
  research(w, 'pyth lazer latency')
  board(w.db, w.root, SUNDAY)
  expect(titles(w.db, 'research')).toEqual(['pyth lazer latency', 'solana board 2026-12-06'])
})

test('Saturday, before 22:00 or switched off files nothing', () => {
  const cases: [string, string][] = [['1', '2026-12-06T04:00:00Z'], ['1', '2026-12-07T03:59:00Z'], ['0', '2026-12-07T04:00:00Z']]
  for (const [on, at] of cases) {
    const w = clocked(on)
    board(w.db, w.root, new Date(at))
    expect(allPlans(w.db)).toEqual([])
  }
})

test('the ask is a fuzz-rig measure with the board steps and cap', () => {
  const w = clocked()
  board(w.db, w.root, SUNDAY)
  const plan = allPlans(w.db)[0]
  if (plan === undefined) throw new Error('no plan filed')
  const ask = maybe(w.root, plan.id, 'ask.md') ?? ''
  for (const part of ['caliperforge/fuzz-rig', '\n**Measure:**', 'solana-install', 'vault-fixture', '--budget 50000000', '--repeats 3', '$1,000']) {
    expect(ask).toContain(part)
  }
  const order = ['`ours`', '`ours-blind`', '`solana-fuzz`'].map((g) => ask.indexOf(g))
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(order[0]).toBeGreaterThan(-1)
  expect(rig(ask, plan)).toContain('cf_work/measure')
  expect(unasked(ask)).toEqual([])
})

test('a tick files the board plan', async () => {
  const w = clocked()
  await tick(w.db, w.root, stub(''), SUNDAY)
  expect(titles(w.db, 'research')).toEqual(['solana board 2026-12-06'])
})

test('a fresh store has the board switched on', () => {
  expect(setting(fresh(join(import.meta.dirname, '../../schema')), 'board.weekly')).toBe('1')
})
