import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fresh, rejects } from '../checks/sqlite.ts'
import type { Read } from '../cli/gh.ts'
import { add } from '../cli/plan.ts'
import { intake } from '../sequencer/capture.ts'
import { homeOf } from '../sequencer/home.ts'
import { daily } from '../sequencer/signals.ts'
import { FORK, SELF } from '../sequencer/workspace.ts'
import { DEFAULT_BUILDER } from '../templates/pr-path.ts'
import { commsPlan } from './comms.ts'
import { homes } from './homes.ts'
import { LANE, LANES, laneOf } from './lanes.ts'
import { allPlans, pipeNamed, planById } from './plans.ts'

const schema = join(import.meta.dirname, '../schema')

const SCIENCE = [['rubin', 'vo-conformance']] as const

const issue = (repo: string): string => `https://github.com/${FORK}/${repo}/issues/1`

const row = (lane: string, repo: string): string => `INSERT INTO plans (pipe_id, template, state, queued_at, lane, seat, origin)
  VALUES ((SELECT id FROM pipes WHERE name = 'bench'), 'pr_path', 'queued', '2026-10-17', '${lane}', 'python_specialist', '${issue(repo)}')`

const asked = (lane: string, repo: string) =>
  ({ number: 1, title: 'Conform', body: 'the ask', url: issue(repo), labels: [{ name: `lane:${lane}` }] })

const canned = (lane: string, repo: string): Read => () => asked(lane, repo)

const RUBIN = ['vo-conformance', 'rubin-alert-monitor', 'neo-watch', 'sky-schema', 'sky-core', 'sky-ui']

const nameOf = (repo: unknown): string => String(repo).split('/').at(-1) ?? ''

function listing(log: string[]): Read {
  return (args) => {
    if (args[0] === 'api') return {}
    if (args[1] === 'view') return asked('rubin', nameOf(args[4]))
    if (args[5] === 'closed') return []
    log.push(String(args[3]))
    const open = { ...asked('rubin', nameOf(args[3])), createdAt: '2026-10-17T09:00:00Z', closedAt: null, stateReason: null }
    return RUBIN.includes(nameOf(args[3])) ? [open] : []
  }
}

it('D3 LANE literals match the constants they replaced', () => {
  expect(LANE.machine).toMatchObject({ seat: DEFAULT_BUILDER, home: SELF })
  expect(LANE.loupe.home).toBe(`${FORK}/atelier-web`)
})

it('1157a D1 the bench lane builds fuzz-bench on its own pipe', () => {
  expect(LANE.bench).toEqual({ template: 'pr_path', seat: 'solidity_specialist', home: `${FORK}/fuzz-bench`, pipe: 'bench' })
  expect(laneOf([{ name: 'lane:bench' }])).toBe('bench')
})

it('1156a D1 the site lane builds site on its own pipe', () => {
  expect(LANE.site).toEqual({ template: 'pr_path', seat: 'web_specialist', home: `${FORK}/site`, pipe: 'site' })
  expect(laneOf([{ name: 'lane:site' }])).toBe('site')
})

it('1247a D4 D5 the loupe lane builds atelier-web on its pipe', () => {
  expect(LANE.loupe).toEqual({ template: 'pr_path', seat: 'web_specialist', home: `${FORK}/atelier-web`, pipe: 'loupe' })
  expect(laneOf([{ name: 'lane:loupe' }])).toBe('loupe')
  expect(laneOf([{ name: 'lane:atelier' }])).toBe('loupe')
})

it('1247c D1 atelier is no longer a lane', () => {
  expect(Object.keys(LANE)).not.toContain('atelier')
  expect(LANES).not.toContain('atelier')
})

it('reads no retired lane label and refuses a lane:bio issue', () => {
  for (const lane of ['uniswap', 'bio', 'scrolls']) expect(laneOf([{ name: `lane:${lane}` }])).toBeNull()
  expect(LANES).toHaveLength(9)
  const filed = add(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-bio-')), `${FORK}/caliperforge#1`, 'ceo', undefined, canned('bio', 'caliperforge'))
  expect(filed).toMatchObject({ state: 'refused', origin: { origin_ref: 'plan.lane_label' } })
})

it('1437 D1 rubin builds its home on its own pipe', () => {
  for (const [lane, repo] of SCIENCE) {
    expect(LANE[lane]).toEqual({ template: 'pr_path', seat: 'python_specialist', home: `${FORK}/${repo}`, pipe: lane })
    expect(laneOf([{ name: `lane:${lane}` }])).toBe(lane)
  }
})

it('1437 D2 the rubin pipe ships on, all day, 2 wide', () => {
  const db = fresh(schema)
  for (const [lane] of SCIENCE) {
    expect(pipeNamed(db, lane)).toMatchObject({ enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 2 })
  }
})

it('1437 D3 plans take rubin and no unlisted lane', () => {
  const db = fresh(schema)
  for (const [lane, repo] of SCIENCE) expect(rejects(db, row(lane, repo))).toBe(false)
  expect(planById(db, 1).lane).toBe('rubin')
  expect(rejects(fresh(schema), row('solana', 'vo-conformance'))).toBe(true)
})

it('1437 D4 a rubin issue queues on its pipe', () => {
  for (const [lane, repo] of SCIENCE) {
    const db = fresh(schema)
    const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-science-')), `${FORK}/${repo}#1`, 'ceo', undefined, canned(lane, repo))
    expect(filed).toMatchObject({ state: 'queued', lane, seat: 'python_specialist' })
    expect(planById(db, Number(filed.plan)).pipe_id).toBe(pipeNamed(db, lane)?.id)
  }
})

it('the fuzzrig lane builds fuzz-rig on its own pipe', () => {
  expect(LANE.fuzzrig).toEqual({ template: 'pr_path', seat: 'typescript_specialist', home: `${FORK}/fuzz-rig`, pipe: 'fuzzrig' })
  expect(laneOf([{ name: 'lane:fuzzrig' }])).toBe('fuzzrig')
})

it('the fuzzrig pipe ships on, all day, two wide', () => {
  expect(pipeNamed(fresh(schema), 'fuzzrig')).toMatchObject({ enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 2 })
})

it('plans take fuzzrig and no unlisted lane', () => {
  const db = fresh(schema)
  expect(rejects(db, row('fuzzrig', 'fuzz-rig'))).toBe(false)
  expect(planById(db, 1).lane).toBe('fuzzrig')
  expect(rejects(fresh(schema), row('solana', 'fuzz-rig'))).toBe(true)
})

it('intake lists fuzz-rig and its issue queues on fuzzrig', () => {
  const log: string[] = []
  intake(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-fuzzrig-')), listing(log))
  expect(log).toContain(`${FORK}/fuzz-rig`)
  const db = fresh(schema)
  const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-fuzzrig-')), `${FORK}/fuzz-rig#1`, 'ceo', undefined, canned('fuzzrig', 'fuzz-rig'))
  expect(filed).toMatchObject({ state: 'queued', lane: 'fuzzrig', seat: 'typescript_specialist' })
  expect(planById(db, Number(filed.plan)).pipe_id).toBe(pipeNamed(db, 'fuzzrig')?.id)
})

it('a lane:fuzzrig issue in a target fork queues on fuzzrig', () => {
  for (const repo of ['solana-fuzz', 'tbb-staking']) {
    const db = fresh(schema)
    const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-fuzzrig-')), `${FORK}/${repo}#1`, 'ceo', undefined, canned('fuzzrig', repo))
    expect(filed).toMatchObject({ state: 'queued', lane: 'fuzzrig', seat: 'typescript_specialist' })
    expect(planById(db, Number(filed.plan)).pipe_id).toBe(pipeNamed(db, 'fuzzrig')?.id)
  }
})

it('a lane:fuzzrig issue elsewhere names fuzz-rig', () => {
  const filed = add(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-fuzzrig-')), `${FORK}/fuzz-bench#1`, 'ceo', undefined,
    canned('fuzzrig', 'fuzz-bench'))
  expect(filed).toMatchObject({ state: 'refused', origin: { origin_ref: 'plan.lane_home' } })
  expect(filed.why).toContain(`the fuzzrig lane builds in ${FORK}/fuzz-rig`)
})

it('the keychaindiff lane builds keychain-diff on its own pipe', () => {
  expect(LANE.keychaindiff).toEqual({ template: 'pr_path', seat: 'typescript_specialist', home: `${FORK}/keychain-diff`, pipe: 'keychaindiff' })
  expect(laneOf([{ name: 'lane:keychaindiff' }])).toBe('keychaindiff')
})

it('the keychaindiff pipe ships on, all day, two wide', () => {
  expect(pipeNamed(fresh(schema), 'keychaindiff')).toMatchObject({ enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 2 })
})

it('plans take keychaindiff and no unlisted lane', () => {
  const db = fresh(schema)
  expect(rejects(db, row('keychaindiff', 'keychain-diff'))).toBe(false)
  expect(planById(db, 1).lane).toBe('keychaindiff')
  expect(rejects(fresh(schema), row('solana', 'keychain-diff'))).toBe(true)
})

it('intake lists keychain-diff, its issue queues on keychaindiff', () => {
  const log: string[] = []
  intake(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-keychaindiff-')), listing(log))
  expect(log).toContain(`${FORK}/keychain-diff`)
  const db = fresh(schema)
  const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-keychaindiff-')), `${FORK}/keychain-diff#1`, 'ceo', undefined,
    canned('keychaindiff', 'keychain-diff'))
  expect(filed).toMatchObject({ state: 'queued', lane: 'keychaindiff', seat: 'typescript_specialist' })
  expect(planById(db, Number(filed.plan)).pipe_id).toBe(pipeNamed(db, 'keychaindiff')?.id)
})

it('a lane:keychaindiff issue elsewhere names keychain-diff', () => {
  const filed = add(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-keychaindiff-')), `${FORK}/fuzz-bench#1`, 'ceo', undefined,
    canned('keychaindiff', 'fuzz-bench'))
  expect(filed).toMatchObject({ state: 'refused', origin: { origin_ref: 'plan.lane_home' } })
  expect(filed.why).toContain(`the keychaindiff lane builds in ${FORK}/keychain-diff`)
})

it('the paydesk lane builds paydesk on its own pipe', () => {
  expect(LANE.paydesk).toEqual({ template: 'pr_path', seat: 'typescript_specialist', home: `${FORK}/paydesk`, pipe: 'paydesk' })
  expect(laneOf([{ name: 'lane:paydesk' }])).toBe('paydesk')
})

it('a lane:paydesk P1 issue queues on paydesk at P1', () => {
  const db = fresh(schema)
  const read: Read = () => ({ ...asked('paydesk', 'paydesk'), labels: [{ name: 'lane:paydesk' }, { name: 'P1' }] })
  const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-paydesk-')), `${FORK}/paydesk#1`, 'ceo', undefined, read)
  expect(filed).toMatchObject({ state: 'queued', lane: 'paydesk', seat: 'typescript_specialist' })
  expect(planById(db, Number(filed.plan))).toMatchObject({ pipe_id: pipeNamed(db, 'paydesk')?.id, priority: 1 })
})

it('the paydesk pipe ships on, all day, two wide', () => {
  expect(pipeNamed(fresh(schema), 'paydesk')).toMatchObject({ enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 2 })
})

it('plans take paydesk and no unlisted lane', () => {
  const db = fresh(schema)
  expect(rejects(db, row('paydesk', 'paydesk'))).toBe(false)
  expect(planById(db, 1).lane).toBe('paydesk')
  expect(rejects(fresh(schema), row('solana', 'paydesk'))).toBe(true)
})

it('a lane:paydesk issue elsewhere names paydesk', () => {
  const filed = add(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-paydesk-')), `${FORK}/fuzz-bench#1`, 'ceo', undefined,
    canned('paydesk', 'fuzz-bench'))
  expect(filed).toMatchObject({ state: 'refused', origin: { origin_ref: 'plan.lane_home' } })
  expect(filed.why).toContain(`the paydesk lane builds in ${FORK}/paydesk`)
})

it('the comms lane builds comms on the internal pipe', () => {
  expect(LANE.comms).toEqual({ template: 'pr_path', seat: 'typescript_specialist', home: `${FORK}/comms`, pipe: 'internal' })
  expect(homes('comms')).toEqual([`${FORK}/comms`])
})

it('a lane:comms issue queues a pr_path plan homed on comms', () => {
  const db = fresh(schema)
  const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-comms-')), `${FORK}/comms#1`, 'ceo', undefined, canned('comms', 'comms'))
  expect(filed).toMatchObject({ state: 'queued', lane: 'comms', seat: 'typescript_specialist' })
  const plan = planById(db, Number(filed.plan))
  expect(plan).toMatchObject({ template: 'pr_path', pipe_id: pipeNamed(db, 'internal')?.id })
  expect(homeOf(plan)).toBe(`${FORK}/comms`)
})

it('a lane:comms issue elsewhere names comms', () => {
  const filed = add(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-comms-')), `${FORK}/caliperforge#1`, 'ceo', undefined,
    canned('comms', 'caliperforge'))
  expect(filed).toMatchObject({ state: 'refused', origin: { origin_ref: 'plan.lane_home' } })
  expect(filed.why).toContain(`the comms lane builds in ${FORK}/comms`)
})

it('the daily clock still files a comms plan', () => {
  const db = fresh(schema)
  daily(db, new Date('2026-10-11T03:00:00Z'))
  expect(allPlans(db)).toMatchObject([{ id: commsPlan(db, 'daily 2026-10-10'), template: 'comms' }])
})

it('1486 D1 rubin 6 homes, machine 2, fuzzrig 3, others 1', () => {
  expect(homes('rubin')).toEqual(RUBIN.map((r) => `${FORK}/${r}`))
  expect(homes('machine')).toEqual([LANE.machine.home, `${FORK}/ledger-rig`])
  expect(homes('fuzzrig')).toEqual([`${FORK}/fuzz-rig`, `${FORK}/solana-fuzz`, `${FORK}/tbb-staking`])
  for (const l of LANES.filter((n) => !['rubin', 'machine', 'fuzzrig'].includes(n))) expect(homes(l)).toEqual([LANE[l].home])
})

it('1486 D2 a lane:rubin issue from either home queues on rubin', () => {
  for (const repo of RUBIN) {
    const db = fresh(schema)
    const filed = add(db, mkdtempSync(join(tmpdir(), 'cf-rubin-')), `${FORK}/${repo}#1`, 'ceo', undefined, canned('rubin', repo))
    expect(filed).toMatchObject({ state: 'queued', lane: 'rubin', seat: 'python_specialist' })
    expect(planById(db, Number(filed.plan)).pipe_id).toBe(pipeNamed(db, 'rubin')?.id)
  }
})

it('1486 D3 intake lists both rubin homes onto the rubin pipe', () => {
  const db = fresh(schema)
  const log: string[] = []
  intake(db, mkdtempSync(join(tmpdir(), 'cf-rubin-')), listing(log))
  expect(log).toEqual(expect.arrayContaining(RUBIN.map((r) => `${FORK}/${r}`)))
  expect(allPlans(db).map((p) => ({ origin: p.origin, lane: p.lane, pipe: p.pipe_id }))).toEqual(
    RUBIN.map((r) => ({ origin: issue(r), lane: 'rubin', pipe: pipeNamed(db, 'rubin')?.id })))
})

it('1486 D4 a lane:rubin issue elsewhere names both homes', () => {
  const filed = add(fresh(schema), mkdtempSync(join(tmpdir(), 'cf-rubin-')), `${FORK}/vcf-conformance#1`, 'ceo', undefined,
    canned('rubin', 'vcf-conformance'))
  expect(filed).toMatchObject({ state: 'refused', origin: { origin_ref: 'plan.lane_home' } })
  expect(filed.why).toContain(`the rubin lane builds in ${FORK}/vo-conformance or ${FORK}/rubin-alert-monitor`)
})
