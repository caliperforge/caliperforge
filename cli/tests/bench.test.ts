import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh, rejects } from '../../checks/sqlite.ts'
import { homeOf } from '../../sequencer/home.ts'
import { planDir, put } from '../../sequencer/workspace.ts'
import { addRun } from '../../store/brief.ts'
import { logged, ofKind } from '../../store/events.ts'
import { type Db, upsertRule } from '../../store/index.ts'
import { dial, lanes } from '../../store/lanes.ts'
import { holderOf, openPipes, pipeNamed, planById, putPlan, type PlanRow } from '../../store/plans.ts'
import { runTokens, spend } from '../../store/runs.ts'
import { dried, scoredSuite } from '../../templates/dry.ts'
import { laneLine } from '../brief.ts'
import type { Read } from '../gh.ts'
import { add } from '../plan.ts'

const schema = join(import.meta.dirname, '../../schema')
const BENCH = 'https://github.com/caliperforge/fuzz-bench/issues/1'
const OURS = 'https://github.com/caliperforge/caliperforge/issues/25'

const canned = (url: string): Read => () =>
  ({ number: Number(url.split('/').at(-1)), title: 'Bench the fuzzers', body: 'the ask', url, labels: [{ name: 'lane:bench' }] })

const root = (): string => mkdtempSync(join(tmpdir(), 'cf-bench-'))

const row = (lane: string): string => `INSERT INTO plans (pipe_id, template, state, queued_at, lane, seat, origin)
  VALUES ((SELECT id FROM pipes WHERE name = 'bench'), 'pr_path', 'queued', '2026-10-13', '${lane}', 'solidity_specialist', '${BENCH}')`

test('D2 plans table takes the bench lane and no unlisted lane', () => {
  expect(rejects(fresh(schema), row('bench'))).toBe(false)
  expect(rejects(fresh(schema), row('solana'))).toBe(true)
})

test('D3 the bench pipe ships on, all day, two wide', () => {
  const d = fresh(schema)
  expect(pipeNamed(d, 'bench')).toMatchObject({ enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 2 })
  expect(openPipes(d, '03:00').map((p) => p.name)).toContain('bench')
})

test('D4 fuzz-bench: bench lane, pipe, solidity seat, home', () => {
  const d = fresh(schema)
  const filed = add(d, root(), 'caliperforge/fuzz-bench#1', 'ceo', undefined, canned(BENCH))
  expect(filed).toMatchObject({ state: 'queued', lane: 'bench', seat: 'solidity_specialist' })
  const plan = planById(d, Number(filed.plan))
  expect(plan.pipe_id).toBe(pipeNamed(d, 'bench')?.id)
  expect(homeOf(plan)).toBe('caliperforge/fuzz-bench')
})

test('D5 a bench issue off fuzz-bench is refused', () => {
  const filed = add(fresh(schema), root(), 'caliperforge/caliperforge#25', 'ceo', undefined, canned(OURS))
  expect(filed.state).toBe('refused')
  expect(filed.why).toContain('the bench lane builds in caliperforge/fuzz-bench')
})

test('D7 brief counts the bench pipe at 03:00', () => {
  const d = fresh(schema)
  dial(d, 1, '2026-10-13')
  expect(laneLine(lanes(d, '03:00'))).toMatch(/^lanes 0\/2 live\/open/)
})

const AT = '2026-09-18T13:00:00.000Z'
const YML = 'repo: euler-xyz/euler-earn\nfix: abc123\n'

const SCORED = 'fuzz-bench/suites/fizz/euler-earn-m01'

/** A plan with its generate.json, target.yml and scored suite. */
function rescorable(state: PlanRow['state'] = 'done', template: PlanRow['template'] = 'bench'): { dir: string; d: Db } {
  const dir = root()
  const d = fresh(schema)
  putPlan(d, { id: 1, pipe_id: Number(pipeNamed(d, 'bench')?.id), target_id: null, template, state, queued_at: AT, step: 4, retries: 0 })
  put(dir, 1, 'target.yml', `${YML}target: euler-earn-m01\ngenerator: fizz\n`)
  put(dir, 1, 'generate.json', JSON.stringify({ suite: 'test/fizz', tokens: 1, seconds: 1 }))
  mkdirSync(join(planDir(dir, 1), SCORED), { recursive: true })
  return { dir, d }
}

function refused(dir: string, d: Db, why: string): void {
  const before = planById(d, 1)
  expect(() => scoredSuite(d, dir, 1)).toThrow(why)
  expect(planById(d, 1)).toEqual(before)
}

test('scoredSuite D2 a non-bench plan is refused untouched', () => {
  const { dir, d } = rescorable('done', 'fire')
  refused(dir, d, 'plan 1 is not a done bench plan')
})

test('scoredSuite D2 a bench plan not done is refused untouched', () => {
  const { dir, d } = rescorable('running')
  refused(dir, d, 'plan 1 is not a done bench plan')
})

test('scoredSuite D2 no generate.json is refused untouched', () => {
  const { dir, d } = rescorable()
  rmSync(join(planDir(dir, 1), 'generate.json'))
  refused(dir, d, 'plan 1 has no generate.json')
})

test('scoredSuite D2 no scored suite is refused untouched', () => {
  const { dir, d } = rescorable()
  rmSync(join(planDir(dir, 1), SCORED), { recursive: true })
  refused(dir, d, 'plan 1 has no fuzz-bench/suites/fizz/euler-earn-m01')
})

test('dry refuses a queued --suite or no checkout, logs nothing', () => {
  const { dir, d } = rescorable('queued')
  expect(() => dried(d, dir, 1, dir, 1)).toThrow('plan 1 is not a done bench plan')
  expect(() => dried(d, dir, 1, dir)).toThrow('plan 1 has no checkout')
  expect(ofKind(d, 'bench.dry')).toEqual([])
})

test('rescore D3 --by takes ceo or coo only', () => {
  expect(() => holderOf('director')).toThrow('--by takes ceo or coo, not director')
})

const RUN = { step: 1, seat: 'fizz_generator', rule_hash: 'a'.repeat(64), provider: 'claude-agent-sdk', model: 'opus', effort: 'high',
  input_tokens: 1, cache_write_tokens: null, cache_write_1h_tokens: null, cache_read_tokens: 0, output_tokens: 1, seconds: 1, exit: 0,
  at: AT, transcript_path: 'x.transcript.jsonl', cost_usd: null }

function creditable(): Db {
  const d = fresh(schema)
  upsertRule(d, { id: RUN.seat, kind: 'card', path: 'seats/seat.md', content_hash: RUN.rule_hash, loaded_at: AT })
  for (const id of [1, 2]) {
    putPlan(d, { id, pipe_id: Number(pipeNamed(d, 'bench')?.id), target_id: null, template: 'bench', state: 'done', queued_at: AT, step: 4, retries: 0 })
  }
  for (const plan of [1, 1, 1, 2]) addRun(d, { ...RUN, plan })
  return d
}

test('spend nets out credited runs, each listed once', () => {
  const d = creditable()
  for (const [plan, cost_usd] of [[1, 1], [1, 2], [1, 4], [2, 8]] as const) addRun(d, { ...RUN, plan, cost_usd })
  const [two, four] = runTokens(d, 1).slice(-2).map(({ id }) => id)
  for (let i = 0; i < 2; i++) logged(d, { plan: 1, kind: 'bench.credit', actor: 'machine', outcome: 'pass', message: 'refire', pointer: null, run: Number(four) })
  logged(d, { plan: 1, kind: 'bench.credit', actor: 'coo', outcome: 'pass', message: 'reach misread', pointer: null, run: Number(two) })
  expect(spend(d, 1)).toEqual({ gross: 7, net: 1, credited: [two, four] })
  expect(spend(d, 3)).toEqual({ gross: 0, net: 0, credited: [] })
})
