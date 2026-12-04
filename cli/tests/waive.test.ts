import { join } from 'node:path'
import { Command } from 'commander'
import { expect, test } from 'vitest'
import { registerApprovals } from '../cf-targets.ts'
import { load } from '../../runner/rules.ts'
import { WAIVED, waived, waivers } from '../../sequencer/waived.ts'
import { ours, plan, world } from '../../sequencer/tests/world.ts'
import { checkout, diffOf, headSha, maybe, put, SELF } from '../../sequencer/workspace.ts'
import { digestOf } from '../../store/approvals.ts'
import { eventsOf, pointers } from '../../store/events.ts'
import { addRail, verdictRows, type Verdict } from '../../store/verdict.ts'

function setup() {
  const { db, root } = world()
  ours(root)
  const { dir } = checkout(root, 1, SELF, 'p1-x')
  const said: string[] = []
  const cf = new Command()
  registerApprovals(cf, { root, db: () => db, out: (s: string) => { said.push(s) } })
  const run = (...args: string[]) => cf.parse(['waive', 'greptile', '1', ...args], { from: 'user' })
  return { db, root, sha: headSha(dir), said, run }
}

test('waive greptile writes the head line and one event', () => {
  const { db, root, sha, said, run } = setup()
  run('--why', 'fork silent since 10-27', '--by', 'coo')
  expect(said).toEqual([`plan 1 greptile waived at ${sha.slice(0, 12)}\n`])
  expect(maybe(root, 1, WAIVED)).toBe(`${sha} coo fork silent since 10-27\n`)
  expect(eventsOf(db, 1, WAIVED)).toEqual([{ actor: 'coo', outcome: 'pass', message: 'fork silent since 10-27' }])
  expect(pointers(db, WAIVED)).toEqual([sha])
  expect(waived(root, 1, sha)).toBe(`waived at ${sha.slice(0, 12)} by coo: fork silent since 10-27`)
  expect(waived(root, 1, 'f'.repeat(40))).toBeNull()
  expect(waived(root, 1, sha.slice(0, 12))).toBeNull()
})

test('a bad --by or --why is refused and writes nothing', () => {
  const { db, root, run } = setup()
  expect(() => run('--why', 'x', '--by', 'director')).toThrow(/--by takes ceo or coo/)
  expect(() => run('--why', '', '--by', 'coo')).toThrow(/--why/)
  expect(() => run('--why', 'a\nb', '--by', 'ceo')).toThrow(/--why/)
  expect(maybe(root, 1, WAIVED)).toBeNull()
  expect(eventsOf(db, 1, WAIVED)).toEqual([])
})

const REFUSED: Verdict = { outcome: 'refuse', subject_digest: 'a'.repeat(64), spans: [], origin_kind: 'rail', origin_ref: 'x', message: 'red', defect_class: null }

function refused(...rails: string[]) {
  const { db, root, said } = setup()
  load(db, join(import.meta.dirname, '..', '..'))
  for (const rail of rails) addRail(db, 'pre_review', 3, 1, rail, REFUSED, 0)
  const cf = new Command()
  registerApprovals(cf, { root, db: () => db, out: (s: string) => { said.push(s) } })
  const run = (rail: string, ...args: string[]) => cf.parse(['waive', 'rail', '1', rail, ...args], { from: 'user' })
  return { db, root, said, run, head: digestOf(diffOf(root, 1)) }
}

const ok = ['--why', 'lint flags untouched upstream code', '--evidence', 'https://x/run/1', '--by', 'coo']

test('waive rail adds a ruling pass and puts the plan on step 3', () => {
  const { db, root, said, run, head } = refused('checks')
  run('checks', ...ok)
  expect(said).toEqual([`plan 1 checks waived at ${head.slice(0, 12)}\n`])
  expect(verdictRows(db, 1).map((v) => [v.rail_id, v.outcome, v.origin_kind, v.origin_ref]))
    .toEqual([['checks', 'refuse', 'rail', 'x'], ['checks', 'pass', 'ruling', 'https://x/run/1']])
  expect(maybe(root, 1, 'rails.waived')).toBe(`${head} checks coo https://x/run/1 lint flags untouched upstream code\n`)
  expect(eventsOf(db, 1, 'rail.waived')).toEqual([{ actor: 'coo', outcome: 'pass', message: 'checks: lint flags untouched upstream code' }])
  expect(pointers(db, 'rail.waived')).toEqual(['https://x/run/1'])
  expect(plan(db, 1).step).toBe(3)
  expect(waivers(root, 1, head)).toEqual(new Map([['checks', `waived at ${head.slice(0, 12)} by coo: lint flags untouched upstream code (evidence https://x/run/1)`]]))
  expect(waivers(root, 1, 'b'.repeat(64)).size).toBe(0)
})

test('each rail takes its own call and writes its own line', () => {
  const { root, run, head } = refused('checks', 'tight')
  run('checks', ...ok)
  run('tight', ...ok)
  expect(maybe(root, 1, 'rails.waived')?.split('\n').map((l) => l.split(' ')[1])).toEqual(['checks', 'tight', undefined])
  expect([...waivers(root, 1, head).keys()]).toEqual(['checks', 'tight'])
})

test('a hand-written secret-scan line is no waiver', () => {
  const { root, head } = refused()
  put(root, 1, 'rails.waived', `${head} secret-scan coo x y\n`)
  expect(waivers(root, 1, head).size).toBe(0)
})

test('a refused waive rail writes no file, row or event', () => {
  const { db, root, run } = refused('checks', 'secret-scan', 'authority', 'ci-green')
  expect(() => run('secret-scan', ...ok)).toThrow('secret-scan is never waived')
  expect(() => run('authority', ...ok)).toThrow('authority is never waived')
  expect(() => run('ci-green', ...ok)).toThrow(/<rail> takes completion-audit, tight, test-weakened, identifiers, checks/)
  expect(() => run('tight', ...ok)).toThrow('plan 1 has no tight refusal to waive')
  expect(() => run('checks', '--why', '', '--evidence', 'x', '--by', 'coo')).toThrow(/--why/)
  expect(() => run('checks', '--why', 'a\nb', '--evidence', 'x', '--by', 'coo')).toThrow(/--why/)
  expect(() => run('checks', '--why', 'a', '--evidence', 'x y', '--by', 'coo')).toThrow(/--evidence/)
  expect(() => run('checks', '--why', 'a', '--evidence', 'x', '--by', 'director')).toThrow(/--by takes ceo or coo/)
  expect(maybe(root, 1, 'rails.waived')).toBeNull()
  expect(verdictRows(db, 1).filter((v) => v.outcome === 'pass')).toEqual([])
  expect(eventsOf(db, 1, 'rail.waived')).toEqual([])
})
