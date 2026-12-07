import { expect, test } from 'vitest'
import type { Packet } from '../../providers/kind.ts'
import { laneLine, waitLine } from '../../cli/brief.ts'
import { waits } from '../../store/brief.ts'
import { release } from '../../store/holds.ts'
import { take } from '../../store/leases.ts'
import type { Read } from '../../cli/gh.ts'
import { addSetting, dropSettings } from '../../store/drift.ts'
import { gated } from '../../store/deliverables.ts'
import { newestRun, ofKind } from '../../store/events.ts'
import { addRule } from '../../store/index.ts'
import { busy } from '../../store/now.ts'
import { amend, cap, dial, forget, lanes, name, priority, record, set, templatePriority, usage, width, windows, type Reading } from '../../store/lanes.ts'
import { addPipe, addPlan, advance, allPlans, live, pipeNamed, retry, rewind } from '../../store/plans.ts'
import { refusalRows } from '../../store/refusals.ts'
import { tick } from '../index.ts'
import { picks } from '../next.ts'
import { relabel, reprice } from '../priority.ts'
import { maybe, put, SELF } from '../workspace.ts'
import { approve, CARRIED, internalPlan, plan, stub, watched, world, type World } from './world.ts'

const ASK = '# hello\n\n- **D1** add `hello()` in `src/hello.ts`\n'

const TODAY = new Date().toISOString().slice(0, 10)
const AT = `${TODAY}T09:00:00.000Z`

const BASE = Date.now()
let seq = 0

const reading = (utilization: number, kind: Reading['rate_limit_type'] = 'seven_day', ago = 0,
  resets = 3 * 86400): Reading => ({
  observed_at: new Date(BASE + (seq += 1) - ago * 1000).toISOString(),
  rate_limit_type: kind,
  resets_at: Math.floor(BASE / 1000) + resets,
  status: 'allowed_warning',
  utilization,
})

function queued(w: World, id: number, pipe: number, at: number): void {
  addPlan(w.db, { pipe_id: pipe, target_id: 1, template: 'pr_path', state: 'queued',
    queued_at: `${TODAY}T00:00:0${String(id)}.000Z`, lane: null, seat: null, origin: null, step: 0 })
  priority(w.db, id, at)
}

/** Issue 34, as `gh issue view` answers it, under whatever labels the test hangs on it. */
const labelled = (...names: string[]): Read => () => ({ number: 34, title: 'a plan of our own', body: 'ask',
  url: `https://github.com/${SELF}/issues/34`, labels: names.map((label) => ({ name: label })) })

function second(w: World): number {
  addPipe(w.db, { name: 'research', enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 1 })
  return Number(pipeNamed(w.db, 'research')?.id)
}

test('queued at the template priority; cf priority moves it',async () => {
  const w = world()
  expect([templatePriority(w.db, 'pr_path'), templatePriority(w.db, 'research'), templatePriority(w.db, 'comms')])
    .toEqual([1, 2, 3])
  priority(w.db, 1, 0)
  expect(plan(w.db, 1)).toMatchObject({ priority: 0 })
  expect(() => { priority(w.db, 99, 0) }).toThrow(/no plan 99/)
  expect(() => { priority(w.db, 1, 2.5) }).toThrow(/cf priority takes P0 to P9/)
  expect(() => { priority(w.db, 1, 10) }).toThrow(/cf priority takes P0 to P9/)
  expect(() => { amend(w.db, 1, { priority: 10 }) }).toThrow(/CHECK/)
  expect(() => { amend(w.db, 1, { priority: 2.5 }) }).toThrow(/CHECK/)
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([1])
})

test('a lane starts plans by priority, up to max_concurrent',() => {
  const w = world()
  queued(w, 2, 1, 0)
  queued(w, 3, 1, 2)
  width(w.db, 1, 3)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 3 }).map((p) => p.id)).toEqual([2, 1, 3])
  expect(picks(w.db, { ...w.pipe, max_concurrent: 2 }).map((p) => p.id)).toEqual([2, 1])
  expect(picks(w.db, { ...w.pipe, max_concurrent: 1 }).map((p) => p.id)).toEqual([2])
  priority(w.db, 3, 0)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 3 }).map((p) => p.id)).toEqual([2, 3, 1])
})

test('a running plan keeps its slot; a blocked one takes none',async () => {
  const w = world()
  queued(w, 2, 1, 2)
  width(w.db, 1, 2)
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([1, 2])
  expect(allPlans(w.db).filter((p) => p.state === 'running')).toHaveLength(2)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 2 })).toEqual([])
  approve(w.db, w.target)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 2 }).map((p) => p.id)).toEqual([1, 2])
  expect(picks(w.db, { ...w.pipe, max_concurrent: 1 }).map((p) => p.id)).toEqual([1, 2])
})

test('D1: a ceo_batch plan is not live unless leased', () => {
  const w = world()
  amend(w.db, 1, { step: 7, state: 'running', wait_reason: 'ceo_batch' })
  expect(lanes(w.db, '09:00').live).toBe(0)
  take(w.db, 1)
  expect(lanes(w.db, '09:00').live).toBe(1)
  queued(w, 2, 1, 1)
  amend(w.db, 2, { state: 'running' })
  expect(lanes(w.db, '09:00').live).toBe(2)
})

test('D2: a plan at the sign-off frees its slot for a queued one', async () => {
  const w = world()
  width(w.db, 1, 1)
  amend(w.db, 1, { step: 7, state: 'running', wait_reason: 'ceo_batch' })
  queued(w, 2, 1, 1)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 1 }).map((p) => p.id)).toEqual([2])
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([2])
  expect(plan(w.db, 2).state).toBe('running')
  expect(waitLine(waits(w.db))).toContain('ceo_batch 1')
  expect(lanes(w.db, '09:00').live).toBe(1)
})

test('D3: a running plan with no wait keeps a stepped plan queued', () => {
  const w = world()
  width(w.db, 1, 1)
  amend(w.db, 1, { state: 'running' })
  queued(w, 2, 1, 1)
  advance(w.db, plan(w.db, 2), 1)
  expect(plan(w.db, 2)).toMatchObject({ step: 1, state: 'queued' })
})

test('D4: a running plan on ready_proof gives up its slot', () => {
  const w = world()
  amend(w.db, 1, { state: 'done' })
  queued(w, 2, 1, 1)
  internalPlan(w.db, w.root, 3)
  amend(w.db, 3, { step: 6, state: 'running' })
  const one = { ...w.pipe, max_concurrent: 1 }
  expect(picks(w.db, one).map((p) => p.id)).toEqual([2])
  amend(w.db, 3, { step: 0 })
  expect(picks(w.db, one).map((p) => p.id)).toEqual([3])
})

test('a step-6 plan waiting on CI keeps its slot', () => {
  const w = world()
  amend(w.db, 1, { step: 6, state: 'running' })
  addRule(w.db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: '0'.repeat(64), loaded_at: TODAY })
  gated(w.db, { plan: 1, step: 3, seat: 'typescript_specialist', diff_digest: 'd'.repeat(64), evidence: 'gated' },
    { tests_pass: true, byte_identical_elsewhere: true, fork_ci_green: false, bot_clean: true, target_warm: true })
  busy(w.db, 1, 'waiting on CI', 'fork CI')
  queued(w, 2, 1, 1)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 1 }).map((p) => p.id)).toEqual([1])
})

test('a plan already under way queues ahead of one not yet started', () => {
  const w = world()
  queued(w, 2, 1, 1)
  queued(w, 3, 1, 0)
  amend(w.db, 1, { step: 2, state: 'queued' })
  expect(live(w.db, w.pipe).map((p) => p.id)).toEqual([1, 3, 2])
})

test('a released plan waits for a free slot within the width',async () => {
  const w = world()
  approve(w.db, w.target)
  width(w.db, 1, 2)
  queued(w, 2, 1, 1)
  put(w.root, 2, 'ask.md', ASK)
  for (const id of [3, 4]) {
    queued(w, id, 1, 1)
    amend(w.db, id, { step: 2, state: 'blocked_on_ceo' })
    put(w.root, id, 'issue.md', ASK)
  }
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([1, 2])

  release(w.db, 3, 'coo')
  release(w.db, 4, 'coo')
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([1, 2])
  expect(lanes(w.db, '09:00').live).toBe(2)

  amend(w.db, 1, { state: 'done' })
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([2, 3])
  expect(lanes(w.db, '09:00').live).toBe(2)
  expect(plan(w.db, 4)).toMatchObject({ step: 2, state: 'queued' })
})

function full(w: World = world()): World {
  width(w.db, 1, 1)
  amend(w.db, 1, { state: 'running' })
  queued(w, 2, 1, 1)
  amend(w.db, 2, { step: 4, retries: 1, head_digest: 'a'.repeat(64), state: 'blocked_on_ceo' })
  put(w.root, 2, 'issue.md', ASK)
  return w
}

function banded(w: World = world()): World {
  dropSettings(w.db, 'lanes.band.p*')
  for (const [key, value] of Object.entries({ p30: '3', p60: '2', p80: '1', p95: '1', p100: 'spot' })) {
    addSetting(w.db, { key: `lanes.band.${key}`, value, who: 'pr', origin_kind: 'ruling', origin_ref: 'lanes-test', set_at: TODAY })
  }
  return w
}

test('a retry onto a full lane waits until a slot frees',async () => {
  const w = world()
  approve(w.db, w.target)
  await tick(w.db, w.root, stub(CARRIED))
  full(w)
  const running = (): number => allPlans(w.db).filter((p) => p.pipe_id === 1 && p.state === 'running').length
  expect(retry(w.db, plan(w.db, 2))).toBe(2)
  expect(plan(w.db, 2)).toMatchObject({ step: 2, state: 'queued' })
  expect(running()).toBe(1)
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([1])
  expect(plan(w.db, 2)).toMatchObject({ step: 2, state: 'queued', wait_reason: 'over_cap' })
  expect(running()).toBe(1)

  amend(w.db, 1, { state: 'done' })
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => [f.plan, f.step])).toEqual([[2, 2]])
})

test('a rewind onto a full lane queues with step, retries, head',() => {
  const w = full()
  rewind(w.db, 2, 4)
  expect(plan(w.db, 2)).toMatchObject({ step: 4, state: 'queued', retries: 0, head_digest: null })
})

test('a retry onto a lane with a free slot runs at once', () => {
  const w = full()
  width(w.db, 1, 2)
  retry(w.db, plan(w.db, 2))
  expect(plan(w.db, 2)).toMatchObject({ step: 2, state: 'running' })
})

test('the cap decides how many pipes worth of plans the tick opens', async () => {
  const w = world()
  queued(w, 2, second(w), 1)
  dial(w.db, 2, AT)
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.pipe)).toEqual(['pr-path', 'research'])
  for (const p of allPlans(w.db)) amend(w.db, p.id, { step: 0, state: 'queued' })
  dial(w.db, 1, AT)
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.pipe)).toEqual(['pr-path'])
  for (const p of allPlans(w.db)) amend(w.db, p.id, { step: 0, state: 'queued' })
  dial(w.db, 0, AT)
  expect(await tick(w.db, w.root, stub(CARRIED))).toEqual([])
})

test('a throw blocks one plan on the director, others step',async () => {
  const w = world()
  approve(w.db, w.target)
  for (let at = 0; at < 6; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1))
  queued(w, 2, second(w), 1)
  dial(w.db, 2, AT)
  const stderr = 'Command failed: git push …\n! [rejected] … (fetch first)'
  const wire = { ...watched([], w.root, 1), send: () => { throw new Error(stderr) } }

  const first = await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(first.find((f) => f.plan === 1)).toMatchObject({ step: 6, outcome: 'needs_ceo', state: 'blocked_on_ceo' })
  expect(first.find((f) => f.plan === 1)?.spans).toContain('machine_fault')
  expect(first.find((f) => f.plan === 2)).toMatchObject({ pipe: 'research' })
  expect(plan(w.db, 1).step).toBe(6)
  expect(maybe(w.root, 1, 'refusal.md')).toMatch(/^step 6 ready [\s\S]*\n {2}- machine_fault\n/)
  expect(refusalRows(w.db, 1)).toEqual([])
})

test('the usage band steps the cap down and back up',() => {
  const w = banded()
  dial(w.db, 4, AT)
  const stepped: (number | null)[] = []
  for (const u of [0.1, 0.45, 0.7, 0.9, 0.97, 0.1]) {
    record(w.db, reading(u))
    stepped.push(cap(w.db).cap)
  }
  expect(stepped).toEqual([3, 2, 1, 1, 0, 3])
  expect(name(0)).toBe('spot')
  expect(name(null)).toBe('none')
})

test('the fuller window rules; old readings hold until reset',() => {
  const w = banded()
  dial(w.db, 4, AT)
  record(w.db, reading(0.1, 'seven_day'))
  record(w.db, reading(0.97, 'five_hour'))
  expect(cap(w.db)).toMatchObject({ dial: 4, band: 0, cap: 0 })
  forget(w.db)
  record(w.db, reading(0.95, 'seven_day', 13 * 3600))
  expect(cap(w.db)).toMatchObject({ dial: 4, band: 1, cap: 1 })
  forget(w.db)
  record(w.db, reading(0.95, 'seven_day', 13 * 3600, -60))
  expect(cap(w.db)).toMatchObject({ dial: 4, band: null, cap: 4 })
})

test('the latest reading is the last observed, not recorded',() => {
  const w = world()
  dial(w.db, 4, AT)
  record(w.db, reading(0.97, 'seven_day', 60))
  expect(cap(w.db)).toMatchObject({ band: 0, cap: 0 })
  record(w.db, reading(0.1, 'seven_day', 3600))
  expect(cap(w.db)).toMatchObject({ band: 0, cap: 0 })
})

test('the band caps the dial and the dial caps the machine',() => {
  const w = banded()
  dial(w.db, 1, AT)
  record(w.db, reading(0.1))
  expect(cap(w.db)).toMatchObject({ dial: 1, band: 3, ceiling: 4, cap: 1 })
  dial(w.db, 4, AT)
  record(w.db, reading(0.7))
  expect(cap(w.db)).toMatchObject({ dial: 4, band: 1, cap: 1 })
  expect(() => { dial(w.db, 5, AT) }).toThrow(/cf lanes takes 0 to 4/)
  expect(() => { dial(w.db, -1, AT) }).toThrow(/cf lanes takes 0 to 4/)
})

test('a band moves by pr; a new key is born in a migration',() => {
  const w = world()
  expect(() => { set(w.db, 'lanes.band.p30', '4', 'pr', AT) }).toThrow(/moves by pr, in a migration/)
  expect(() => { set(w.db, 'lanes.spot', '1', 'ceo', AT) }).toThrow(/born in a migration/)
  set(w.db, 'lanes.ceiling', '3', 'pr', AT)
  expect(cap(w.db).ceiling).toBe(3)
})

test('cf brief and the queue query show live against open', async () => {
  const w = world()
  queued(w, 2, second(w), 1)
  expect(laneLine(lanes(w.db, '09:00'))).toBe('lanes 0/2 live/open\tcap 2\tdial 2\tband none\tceiling 4\n')
  await tick(w.db, w.root, stub(CARRIED))
  expect(lanes(w.db, '09:00')).toMatchObject({ live: 2, open: 2 })
  dial(w.db, 0, AT)
  expect(laneLine(lanes(w.db, '09:00'))).toBe('lanes 2/0 live/open\tcap spot\tdial 0\tband none\tceiling 4\n')
})

test('a relabelled issue re-prices its plan and steps it first',async () => {
  const w = world()
  internalPlan(w.db, w.root, 2, 'a plan the ticket re-prices', 34, 2)
  expect(picks(w.db, w.pipe).map((p) => p.id)).toEqual([1])
  const fired = await tick(w.db, w.root, stub(CARRIED), undefined, undefined, undefined, 0, labelled('lane:machine', 'P0'))
  expect(plan(w.db, 2).priority).toBe(0)
  expect(fired.map((f) => f.plan)).toEqual([2])
})

test('an unread issue or two P labels keep the priority',async () => {
  const w = world()
  internalPlan(w.db, w.root, 2, 'a plan the ticket cannot re-price', 34, 2)
  const unread: Read = () => { throw new Error('gh: could not resolve to an issue') }
  for (const read of [unread, labelled('P0', 'P2')]) {
    const fired = await tick(w.db, w.root, stub(CARRIED), undefined, undefined, undefined, 0, read)
    expect(plan(w.db, 2).priority).toBe(2)
    expect(fired.map((f) => f.plan)).toEqual([1])
    for (const p of allPlans(w.db)) amend(w.db, p.id, { step: 0, state: 'queued' })
  }
})

test('an unread issue logs a swallowed reprice', () => {
  const w = world()
  internalPlan(w.db, w.root, 2, undefined, 34, 2)
  const unread: Read = () => { throw new Error('gh: could not resolve to an issue') }
  reprice(w.db, unread)
  expect(plan(w.db, 2).priority).toBe(2)
  expect(ofKind(w.db, 'swallowed')).toEqual([{ plan: 2, kind: 'swallowed', actor: 'reprice', outcome: 'pass', message: 'gh: could not resolve to an issue' }])
})

const HAND = { actor: 'ceo', why: 'first' }
const never = (): never => { throw new Error('called') }

test('D1: relabel moves the P label, then the row reprice reads', () => {
  const w = world()
  internalPlan(w.db, w.root, 2, undefined, 34, 2)
  const calls: string[][] = []
  relabel(w.db, 2, 0, HAND, labelled('lane:machine', 'P2'), (args) => { calls.push(args); return '' })
  expect(calls).toEqual([['issue', 'edit', '34', '--repo', SELF, '--add-label', 'P0', '--remove-label', 'P2']])
  expect(plan(w.db, 2).priority).toBe(0)
  expect(ofKind(w.db, 'priority').map((e) => e.message)).toEqual(['P2 → P0: first'])
  reprice(w.db, labelled('lane:machine', 'P0'))
  expect(plan(w.db, 2).priority).toBe(0)
})

test('D2: relabel on a plan with no origin calls no gh', () => {
  const w = world()
  queued(w, 2, w.pipe.id, 2)
  relabel(w.db, 2, 0, HAND, never, never)
  expect(plan(w.db, 2).priority).toBe(0)
  expect(ofKind(w.db, 'priority').map((e) => e.message)).toEqual(['P2 → P0: first'])
})

test('D3: relabel refuses an out-of-range n before any gh', () => {
  const w = world()
  internalPlan(w.db, w.root, 2, undefined, 34, 2)
  for (const n of [10, 2.5]) expect(() => { relabel(w.db, 2, n, HAND, never, never) }).toThrow(/cf priority takes P0 to P9/)
  expect(plan(w.db, 2).priority).toBe(2)
})

test('D4: a gh failure fails relabel and keeps the row', () => {
  const w = world()
  internalPlan(w.db, w.root, 2, undefined, 34, 2)
  expect(() => { relabel(w.db, 2, 0, HAND, labelled('P2'), never) }).toThrow(/called/)
  expect(plan(w.db, 2).priority).toBe(2)
})

test('one window row each: our tokens beside the cap',async () => {
  const w = world()
  approve(w.db, w.target)
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED))
  record(w.db, reading(0.45))
  const rows = windows(w.db)
  expect(rows.map((r) => r.kind)).toEqual(['five_hour', 'seven_day'])
  expect(rows.map((r) => r.tokens)).toEqual([120, 120])
  expect(rows.map((r) => r.runs)).toEqual([2, 2])
  expect(rows.map((r) => r.cap)).toEqual([2, 2])
  expect(rows.map((r) => r.utilisation)).toEqual([null, 0.45])
})

/** A run's own reading steps the band. */
test('past 80% of the week one lane, past 95% none', async () => {
  const w = banded()
  approve(w.db, w.target)
  dial(w.db, 4, AT)
  const inner = stub(CARRIED)
  const full = { ...inner, fire: async (p: Packet) => ({ ...(await inner.fire(p)), limits: [reading(0.83)] }) }
  const ran = (): boolean => newestRun(w.db) > 0
  for (let at = 0; at < 4 && !ran(); at += 1) await tick(w.db, w.root, full)
  expect(usage(w.db)).toEqual([{ kind: 'seven_day', utilisation: 0.83 }])
  expect(cap(w.db)).toMatchObject({ dial: 4, band: 1, cap: 1 })
  record(w.db, reading(0.97))
  expect(await tick(w.db, w.root, full)).toEqual([])
})
