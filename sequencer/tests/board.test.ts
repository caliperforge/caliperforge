import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { addSetting, setting } from '../../store/drift.ts'
import { kindsOf } from '../../store/events.ts'
import { LANE, set } from '../../store/lanes.ts'
import { lanePipe } from '../../store/origins.ts'
import { addPlan, allPlans, briefed, dropPlan, end, pipeNamed, planRows, titles } from '../../store/plans.ts'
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
  addSetting(w.db, { key: 'board.weekly', value: on, who: 'ceo', origin_kind: 'ruling', origin_ref: 'ceo-2026-11-30', set_at: '2026-11-30' })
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

const STAGES = ['install', 'ours', 'ours-blind', 'solana-fuzz']

const night = (day: string): string[] => STAGES.map((s) => `solana board ${day} ${s}`)

const SATURDAY = new Date('2026-12-06T04:00:00Z')

const BOARD = night('2026-12-06')

function chain(w: World): unknown[] {
  return planRows(w.db).map((r) => [r.title, r.state, r.waits_on])
}

test('22:00 on any night files four plans, each on the last', () => {
  const w = clocked()
  board(w.db, w.root, SATURDAY)
  const plans = allPlans(w.db)
  const filed = night('2026-12-05')
  expect(titles(w.db, 'research')).toEqual(filed)
  const [a, b, c] = plans.map((p) => p.id)
  expect(chain(w)).toEqual([[filed[0], 'queued', null], [filed[1], 'blocked_on_ceo', a], [filed[2], 'blocked_on_ceo', b], [filed[3], 'blocked_on_ceo', c]])
  for (const p of plans) {
    expect(p).toMatchObject({ template: 'research', lane: null, origin: null, seat: LANE.research.seat, pipe_id: pipeNamed(w.db, 'research')?.id })
    expect(kindsOf(w.db, p.id)).toEqual([{ kind: 'filed', outcome: 'pass' }])
  }
})

test('a second call the same night files nothing, even after done', () => {
  const w = clocked()
  board(w.db, w.root, SUNDAY)
  board(w.db, w.root, new Date('2026-12-07T05:30:00Z'))
  expect(allPlans(w.db)).toHaveLength(4)
  for (const p of allPlans(w.db)) end(w.db, p.id, 'done')
  board(w.db, w.root, new Date('2026-12-07T05:45:00Z'))
  expect(allPlans(w.db)).toHaveLength(4)
})

test('the next night files its own chain once the last is done', () => {
  const w = clocked()
  board(w.db, w.root, SATURDAY)
  for (const p of allPlans(w.db)) end(w.db, p.id, 'done')
  board(w.db, w.root, SUNDAY)
  board(w.db, w.root, new Date('2026-12-07T05:30:00Z'))
  expect(titles(w.db, 'research')).toEqual([...night('2026-12-05'), ...BOARD])
})

test('an open or halted earlier board holds the Sunday board', () => {
  const w = clocked()
  const earlier = ['solana board 2026-11-29 install', 'solana board 2026-11-29 ours']
  const install = research(w, earlier[0] ?? '')
  const open = research(w, earlier[1] ?? '')
  board(w.db, w.root, SUNDAY)
  end(w.db, install, 'done')
  end(w.db, open, 'halted', 'wall')
  board(w.db, w.root, SUNDAY)
  expect(titles(w.db, 'research')).toEqual(earlier)
  end(w.db, open, 'refused')
  board(w.db, w.root, SUNDAY)
  expect(titles(w.db, 'research')).toEqual([...earlier, ...BOARD])
})

test('a research plan that is not a board does not hold it', () => {
  const w = clocked()
  research(w, 'pyth lazer latency')
  board(w.db, w.root, SUNDAY)
  expect(titles(w.db, 'research')).toEqual(['pyth lazer latency', ...BOARD])
})

test('before 22:00 or switched off files nothing', () => {
  const cases: [string, string][] = [['1', '2026-12-07T03:59:00Z'], ['0', '2026-12-07T04:00:00Z']]
  for (const [on, at] of cases) {
    const w = clocked(on)
    board(w.db, w.root, new Date(at))
    expect(allPlans(w.db)).toEqual([])
  }
})

test('each stage asks a fuzz-rig measure with its own steps', () => {
  const w = clocked()
  board(w.db, w.root, SUNDAY)
  const [install, ...generators] = allPlans(w.db).map((plan) => ({ plan, ask: maybe(w.root, plan.id, 'ask.md') ?? '' }))
  if (install === undefined) throw new Error('no plan filed')
  for (const part of ['solana-install', 'vault-fixture', 'built.txt', 'dropped.tsv']) expect(install.ask).toContain(part)
  generators.forEach(({ ask }, i) => {
    const g = STAGES[i + 1] ?? ''
    for (const part of ['built.txt', `--generator ${g} `, '--targets <target> ', 'one target at a time', '--budget 50000000', '--repeats 3', '$1,000',
      `Skip any (target, repeat) row for \`${g}\` already in the folder`, 'any target in `dropped.tsv`']) {
      expect(ask).toContain(part)
    }
  })
  for (const { plan, ask } of [install, ...generators]) {
    expect(ask.includes('board report')).toBe(ask.startsWith(`# ${BOARD[3] ?? ''}\n`))
    expect(ask).toContain('\n**Output:** ~/cf_work/board/solana\n')
    expect(ask).not.toMatch(/cf_work\/board\/\d/)
    expect(ask).toContain('caliperforge/fuzz-rig')
    expect(ask).toContain('\n**Measure:**')
    expect(rig(ask, plan)).toContain('cf_work/measure')
    expect(unasked(ask)).toEqual([])
  }
})

test('install retries an older-commit drop, skips one at HEAD', () => {
  const w = clocked()
  board(w.db, w.root, SUNDAY)
  const [install, ...generators] = allPlans(w.db).map((plan) => maybe(w.root, plan.id, 'ask.md') ?? '')
  for (const part of ['`dropped.tsv` row whose third tab-separated field is the clone\'s `git rev-parse HEAD`',
    'a row with another commit or no third field is retried', 'removing its `dropped.tsv` row',
    'tab-separated target, first error line and the clone\'s HEAD commit, in place of its earlier row',
    'or a `dropped.tsv` row\'s third field is not the clone\'s `git rev-parse HEAD`']) {
    expect(install).toContain(part)
  }
  for (const ask of generators) {
    expect(ask).toContain('and any target in `dropped.tsv`.')
    expect(ask).not.toContain('HEAD')
  }
})

test('a tick files the board plans in a chain', async () => {
  const w = clocked()
  await tick(w.db, w.root, stub(''), SUNDAY)
  expect(titles(w.db, 'research')).toEqual(BOARD)
  const ids = allPlans(w.db).map((p) => p.id)
  expect(planRows(w.db).map((r) => r.waits_on)).toEqual([null, ...ids.slice(0, 3)])
})

test('a fresh store has no board setting', () => {
  expect(setting(fresh(join(import.meta.dirname, '../../schema')), 'board.weekly')).toBeUndefined()
})
