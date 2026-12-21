import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { addPart } from '../../store/parts.ts'
import { end, type PlanRow, putPlan, terminal } from '../../store/plans.ts'
import { planDir, put, reap, srcDir } from '../workspace.ts'
import { world, type World } from './world.ts'

function laid(w: World, plan: number, state: PlanRow['state']): string {
  putPlan(w.db, { id: plan, pipe_id: w.pipe.id, target_id: 1, template: 'pr_path', state, queued_at: '2026-09-20', step: 3, retries: 0 })
  writeFileSync(join(srcDir(w.root, plan), 'hello.ts'), 'export const hello = 1\n')
  put(w.root, plan, 'refusal.md', 'the rails said no\n')
  mkdirSync(scratchOf(w, plan), { recursive: true })
  writeFileSync(join(scratchOf(w, plan), 'run.log'), 'ran\n')
  return join(planDir(w.root, plan), 'src')
}

function scratchOf(w: World, plan: number): string {
  return join(planDir(w.root, plan), 'scratch')
}

test('a finished plan loses its checkout and keeps its paper', () => {
  const w = world()
  const src = laid(w, 20, 'done')
  expect(reap(w.root, terminal(w.db))).toEqual([20])
  expect(existsSync(src)).toBe(false)
  expect(existsSync(scratchOf(w, 20))).toBe(false)
  expect(existsSync(join(planDir(w.root, 20), 'refusal.md'))).toBe(true)
})

test('a finished plan with no checkout left loses its scratch', () => {
  const w = world()
  rmSync(laid(w, 25, 'done'), { recursive: true })
  expect(reap(w.root, terminal(w.db))).toEqual([25])
  expect(existsSync(scratchOf(w, 25))).toBe(false)
})

test('refused and halted go the same way', () => {
  const w = world()
  const gone = [laid(w, 21, 'refused'), laid(w, 22, 'halted')]
  expect(reap(w.root, terminal(w.db)).sort()).toEqual([21, 22])
  expect(gone.map((dir) => existsSync(dir))).toEqual([false, false])
})

test('a plan still in play keeps its checkout', () => {
  const w = world()
  const live = (['queued', 'running', 'blocked_on_ceo'] as const).map((state, at) => laid(w, 30 + at, state))
  expect(reap(w.root, terminal(w.db))).toEqual([])
  expect(live.map((dir) => existsSync(dir))).toEqual([true, true, true])
  expect([30, 31, 32].map((plan) => existsSync(scratchOf(w, plan)))).toEqual([true, true, true])
})

test('a walled plan keeps src/ until its suite is archived', () => {
  const w = world()
  const src = laid(w, 24, 'done')
  mkdirSync(join(src, 'test/fizz'), { recursive: true })
  put(w.root, 24, 'generate.json', JSON.stringify({ suite: 'test/fizz', wall: 'the cost wall' }))
  expect(reap(w.root, terminal(w.db))).toEqual([])
  expect(existsSync(join(src, 'test/fizz'))).toBe(true)
  expect(existsSync(scratchOf(w, 24))).toBe(true)
  put(w.root, 24, 'generate.json', JSON.stringify({ suite: 'test/fizz', wall: 'the cost wall', partial: 'the cost wall' }))
  expect(reap(w.root, terminal(w.db))).toEqual([24])
  expect(existsSync(src)).toBe(false)
  expect(existsSync(scratchOf(w, 24))).toBe(false)
})

test('a done part keeps src/ until its parent finishes', () => {
  const w = world()
  const parent = laid(w, 40, 'queued')
  const part = laid(w, 41, 'done')
  addPart(w.db, { parent: 40, n: 0, url: 'https://github.com/o/r/issues/41', title: 'part', body: '', plan: 41 })
  expect(reap(w.root, terminal(w.db))).toEqual([])
  expect(existsSync(part)).toBe(true)
  expect(existsSync(scratchOf(w, 41))).toBe(true)
  end(w.db, 40, 'done')
  expect(reap(w.root, terminal(w.db)).sort()).toEqual([40, 41])
  expect([parent, part].map((dir) => existsSync(dir))).toEqual([false, false])
})

test('a second pass over the same plans removes nothing', () => {
  const w = world()
  laid(w, 23, 'done')
  expect(reap(w.root, terminal(w.db))).toEqual([23])
  expect(reap(w.root, terminal(w.db))).toEqual([])
})
