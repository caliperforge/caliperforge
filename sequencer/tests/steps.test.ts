import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import type { Read } from '../../cli/gh.ts'
import { gates } from '../../store/approvals.ts'
import { pushedRow } from '../../store/deliverables.ts'
import { addRule, migrate, open } from '../../store/index.ts'
import { returnToLane } from '../../store/holds.ts'
import { dial, hours } from '../../store/lanes.ts'
import { addPart } from '../../store/parts.ts'
import { profile } from '../../store/profile.ts'
import type { Provider } from '../../providers/kind.ts'
import { eventsOf, logged, runRows } from '../../store/events.ts'
import { addPipe, addPlan, briefed, dropPlan, end, pipeNamed, planById, planRows, putPlan, requeue, type PlanRow } from '../../store/plans.ts'
import { addAccount, targetRow } from '../../store/targets.ts'
import { afterOf, allTickets, recordListing } from '../../store/tickets.ts'
import { steps as comms, draft } from '../../templates/comms.ts'
import { at, steps } from '../../templates/pr-path.ts'
import { woke } from '../director.ts'
import { drift } from '../drift.ts'
import { released } from '../fixer.ts'
import { dry, tick } from '../index.ts'
import { memory } from '../memory.ts'
import { route } from '../next.ts'
import { PARKS } from '../parks.ts'
import type { Wire } from '../push.ts'
import { blocked, mapOf, measure } from '../steps.ts'
import { maybe, put } from '../workspace.ts'
import { REGISTRY } from './drifting.ts'
import { issues, plan as planOf, stub, world, type World } from './world.ts'

beforeEach(() => { vi.spyOn(memory, 'mb').mockReturnValue(8192) })

afterEach(() => { vi.restoreAllMocks() })

const home = 'caliperforge/caliperforge'
const url = (no: number) => `https://github.com/${home}/issues/${String(no)}`
const pushed = (db: ReturnType<typeof open>, plan: number) => {
  pushedRow(db, { plan, step: 6, seat: 'typescript_specialist', diff_digest: 'd'.repeat(64),
    evidence: `https://github.com/${home}/pull/1` }, gates(db, plan, 'd'.repeat(64)))
}

function listed(after: string) {
  const db = open(':memory:')
  migrate(db, join(import.meta.dirname, '../../schema'))
  addRule(db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: '0'.repeat(64), loaded_at: '2026-10-04' })
  addPipe(db, { name: 'after', enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 2 })
  recordListing(db, home, [1, 2, 3, 4, 5, 6].map((number) => ({ number, title: `t${String(number)}`,
    body: number === 2 ? `b\n\nAfter: ${after}\n` : 'x', url: url(number), labels: [{ name: 'lane:machine' }], createdAt: '2026-10-03',
    closedAt: null, stateReason: null })), false)
  const plan = (no: number, state: PlanRow['state']) => addPlan(db, { pipe_id: 1, target_id: null, template: 'pr_path', state,
    queued_at: '2026-10-04', lane: 'machine', seat: 'typescript_specialist', origin: url(no), step: 0 })
  return { db, root: mkdtempSync(join(tmpdir(), 'cf-split-')), plan }
}

function split(a2: PlanRow['state']) {
  const { db, root, plan } = listed('#1')
  const [a, b, a1, a2Plan] = [plan(1, 'done'), plan(2, 'running'), plan(3, 'done'), plan(4, a2)]
  pushed(db, a1)
  addPart(db, { parent: a, n: 0, url: url(3), title: 't3', body: 'x', plan: a1 })
  addPart(db, { parent: a, n: 1, url: url(4), title: 't4', body: 'x', plan: a2Plan, after: 0 })
  const row = () => planRows(db).find((r) => r.id === b)
  return { db, root, b, a2: a2Plan, plan, row }
}

function both(c: PlanRow['state']) {
  const { db, root, plan } = listed('#1, #6')
  const [a, b, cPlan] = [plan(1, 'done'), plan(2, 'running'), plan(6, c)]
  pushed(db, a)
  const row = () => planRows(db).find((r) => r.id === b)
  return { db, root, b, c: cPlan, row }
}

test('D1 an After on a split waits on its open part', () => {
  const { db, root, b, a2, row } = split('running')
  expect(measure(db, root, planById(db, b))).toMatchObject({ outcome: 'pass', held: true, spans: ['#4'] })
  expect(row()).toMatchObject({ state: 'blocked_on_ceo', step: 0, waits_on: a2 })
  expect(row()?.held_why).toContain('#4 (part of #1)')
  expect(maybe(root, b, 'parked.md')).toContain('#4')
})

test('D2 once the last part lands, the After passes', () => {
  const { db, root, b, a2, row } = split('running')
  measure(db, root, planById(db, b))
  end(db, a2, 'done')
  pushed(db, a2)
  released(db, root, new Date('2026-10-04T09:00:00.000Z'), () => undefined)
  expect(row()).toMatchObject({ state: 'queued', step: 0, waits_on: null })
  const again = measure(db, root, planById(db, b))
  expect(again.outcome).toBe('pass')
  expect(again.held).toBeUndefined()
})

test('D3 a part that split too is followed to its own part', () => {
  const { db, root, b, a2, plan, row } = split('done')
  const a2a = plan(5, 'running')
  addPart(db, { parent: a2, n: 0, url: url(5), title: 't5', body: 'x', plan: a2a })
  measure(db, root, planById(db, b))
  expect(row()).toMatchObject({ state: 'blocked_on_ceo', waits_on: a2a })
})

test('D4 a halted part holds the After for the COO', () => {
  const { db, root, b, row } = split('halted')
  expect(measure(db, root, planById(db, b)).held).toBe(true)
  expect(row()).toMatchObject({ state: 'blocked_on_ceo', waits_on: null, held_by: 'coo', held_why: '#4 (part of #1) ended halted' })
})

test('D1 After: #1, #6 is recorded as [1,6]', () => {
  expect(afterOf('After: #745, #748\n\n- After: #7\n\nAfter: #9\n')).toEqual([745, 748, 9])
  expect(afterOf('x')).toEqual([])
  const { db } = listed('#1, #6')
  expect(allTickets(db).filter((t) => t.number <= 2).map((t) => t.after)).toEqual([null, '[1,6]'])
})

test('D2 an After on two issues waits on the open one', () => {
  const { db, root, b, c, row } = both('running')
  expect(measure(db, root, planById(db, b))).toMatchObject({ outcome: 'pass', held: true, spans: ['#6'] })
  expect(row()).toMatchObject({ state: 'blocked_on_ceo', waits_on: c })
  expect(row()?.held_why).toContain('#6')
})

test('D3 once both issues land, the After passes', () => {
  const { db, root, b, c, row } = both('running')
  measure(db, root, planById(db, b))
  end(db, c, 'done')
  pushed(db, c)
  released(db, root, new Date('2026-10-04T09:00:00.000Z'), () => undefined)
  expect(row()).toMatchObject({ state: 'queued', waits_on: null })
  const again = measure(db, root, planById(db, b))
  expect(again.outcome).toBe('pass')
  expect(again.held).toBeUndefined()
})

test('D4 a halted second issue holds the After for the COO', () => {
  const { db, root, b, c, row } = both('halted')
  expect(measure(db, root, planById(db, b)).held).toBe(true)
  expect(row()).toMatchObject({ state: 'blocked_on_ceo', waits_on: null, held_by: 'coo', held_why: `#6's plan ${String(c)} ended halted` })
})

test('a comms plan steps through templates/comms.ts', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) expect(mapOf('comms').at(n)).toEqual(comms[n])
  expect(mapOf('comms').steps.map((s) => [s.step, s.name])).toEqual(
    ['gather', 'draft', 'facts', 'text_review', 'desk', 'publish', 'capture', 'grow', 'pack', 'score'].map((name, i) => [i, name]))
  expect(mapOf('comms').steps.filter((s) => s.fires !== 'kernel')).toMatchObject([
    { step: 1, name: 'draft', fires: 'seat', runs: 'writer' }, { step: 3, name: 'text_review', fires: 'seat', runs: 'text_review' },
    { step: 7, name: 'grow', fires: 'seat', runs: 'growth_lead' }])
})

test('D5: a step no map has throws; research has five', () => {
  expect(() => mapOf('comms').at(10)).toThrow('comms has no step 10')
  expect(() => mapOf('research').at(5)).toThrow('research has no step 5')
  expect(mapOf('research').steps.map((s) => s.name)).toEqual(['question', 'gather', 'check', 'review', 'record'])
})

const POST = 'Post: AI finds bugs faster than people fix them'
const NOTE = `not a post plan: "${POST}" starts with none of daily, ship, weekly, catchup`
const never: Provider = { name: 'claude-agent-sdk', fire: () => { throw new Error('no seat fires') } }

const posting = (title: string): World => {
  const w = world()
  const { queued_at } = planOf(w.db, 1)
  dropPlan(w.db, 1)
  putPlan(w.db, { id: 1, pipe_id: 1, target_id: 1, template: 'comms', state: 'queued', queued_at, step: 0, retries: 0 })
  briefed(w.db, 1, { title, what: null, why: null, ends: null })
  requeue(w.db, 1, 1)
  put(w.root, 1, 'packet.json', JSON.stringify({ landed: [], refusals: [] }))
  return w
}

test('D1 a Post: title refuses at draft, naming the prefixes', async () => {
  const w = posting(POST)
  expect(await draft(w.db, w.root, planOf(w.db, 1), mapOf('comms').at(1), never)).toEqual({ outcome: 'refuse', spans: ['plans'], note: NOTE })
})

test('D2 D5 a Post: plan stops for the COO, not done', async () => {
  const w = posting(POST)
  expect(drift(w.db, REGISTRY.filter((e) => e.name === 'comms_not_a_post'), new Date())).toEqual([])
  const coo: Provider = { name: 'claude-agent-sdk', fire: (p) => p.prompt.includes('# writer') ? never.fire(p) : stub('').fire(p) }
  for (let n = 0; n < 2; n += 1) await tick(w.db, w.root, coo)
  expect(eventsOf(w.db, 1, 'draft').map((e) => e.outcome)).toEqual(['refuse', 'refuse'])
  expect(planRows(w.db).find((r) => r.id === 1)).toMatchObject({ state: 'blocked_on_ceo', held_by: 'coo', held_why: NOTE })
  expect(runRows(w.db).map((r) => r.seat)).not.toContain('writer')
  expect(drift(w.db, REGISTRY.filter((e) => e.name === 'comms_not_a_post'), new Date())).toMatchObject([{ state: 'seen' }])
})

test('D3 a daily plan still fires the writer', async () => {
  const w = posting('daily 2026-10-23')
  const got = await draft(w.db, w.root, planOf(w.db, 1), mapOf('comms').at(1), stub('no fence'))
  expect(got.note).not.toMatch(/^not a post plan/)
  expect(runRows(w.db).map((r) => r.seat)).toEqual(['writer'])
})

test('a pr_path plan steps as templates/pr-path.ts does', () => {
  for (const { step } of steps) {
    for (const lang of [null, 'kotlin']) expect(mapOf('pr_path').at(step, lang)).toEqual(at(step, lang))
  }
  expect(mapOf('pr_path').last(8)).toBe(true)
})

/** 14:00 in Guatemala. */
const DAY = new Date('2026-09-18T20:00:00.000Z')

function benched(step: number, template: PlanRow['template'] = 'bench') {
  const db = fresh(join(import.meta.dirname, '../../schema'))
  dial(db, 3, '2026-09-18T13:00:00.000Z')
  putPlan(db, { id: 1, pipe_id: Number(pipeNamed(db, 'bench')?.id), target_id: null, template, state: 'queued', queued_at: '2026-09-18T13:00:00.000Z', step, retries: 0,
    ...(template === 'pr_path' ? { lane: 'bench' as const, seat: 'solidity_specialist', origin: 'https://github.com/caliperforge/fuzz-bench/issues/1' } : {}) })
  return db
}

test('a bench-template plan has no steps', () => {
  expect(mapOf('bench').steps).toEqual([])
  expect(() => mapOf('bench').at(0)).toThrow('bench has no step 0')
})

test('route refuses a bench-template plan at every step', () => {
  for (const step of [0, 1, 2, 3]) {
    const db = benched(step)
    expect(route(db, planById(db, 1), DAY)).toEqual({ wait: 'no_step_map', on: null })
    expect(blocked(db, planById(db, 1))).toBe('no_step_map')
    expect(dry(db, DAY).would).toEqual([])
  }
})

test('a tick fires nothing for a bench-template plan', async () => {
  const db = benched(2)
  expect(await tick(db, mkdtempSync(join(tmpdir(), 'cf-bench-')), stub(''), DAY)).toEqual([])
  expect(planById(db, 1)).toMatchObject({ state: 'queued', step: 2 })
})

test('a fuzz-bench pr_path plan routes through pr_path', () => {
  for (const step of [0, 2]) {
    const db = benched(step, 'pr_path')
    expect(route(db, planById(db, 1), DAY)).toEqual({ fire: mapOf('pr_path').at(step) })
  }
})

test('D5 a pr_path plan on the bench pipe is never bench_night', () => {
  const db = benched(0, 'pr_path')
  expect(blocked(db, planById(db, 1))).toBeNull()
})

test('bench_night reports a bench.fired outside the refuzz window', () => {
  const db = benched(2)
  const night = REGISTRY.filter((e) => e.name === 'bench_night')
  const fired = { plan: 1, kind: 'bench.fired', actor: 'score', outcome: 'pass' as const, message: 'score', pointer: null, run: null }
  const now = new Date('2026-09-19T18:00:00Z')
  logged(db, fired, '2026-09-19 05:00:00')
  expect(drift(db, night, now)).toEqual([])
  logged(db, fired, '2026-09-18 21:00:00')
  expect(drift(db, night, now)).toMatchObject([{ name: 'bench_night', state: 'seen' }])
  hours(db, Number(pipeNamed(db, 'refuzz')?.id), '00:00', '23:59')
  expect(drift(db, night, now)).toEqual([])
})

const NO_AI = 'Please, no AI-generated contributions.'

function widget(contributing: string, body = 'b'): Read {
  return (args) => {
    if (String(args[1]).includes('/git/trees/')) return { tree: [{ path: 'CONTRIBUTING.md', type: 'blob', sha: 'c' }] }
    if (String(args[1]).includes('/git/blobs/')) return { content: Buffer.from(contributing).toString('base64') }
    if (args[0] === 'issue') {
      return { number: 12, title: 'hello', body, state: 'OPEN', url: 'https://github.com/acme/widget/issues/12', author: { login: 'keeper' },
        assignees: [], comments: [], closedByPullRequestsReferences: [], projectItems: [] }
    }
    if (args[0] === 'search' || !args.includes('merged')) return []
    return [{ url: 'https://github.com/acme/widget/pull/2', author: { login: 'outsider' }, mergedBy: { login: 'keeper' },
      body: 'b', additions: 1, deletions: 0, files: [{ path: 'src/a.ts' }] }]
  }
}

test('D2 a closed stance refuses step 0 and refuses the target', () => {
  const w = world()
  expect(measure(w.db, w.root, planOf(w.db, 1), widget(`${NO_AI}\n`))).toMatchObject({ outcome: 'refuse', held: true,
    note: `ai stance: closed — "${NO_AI}" https://github.com/acme/widget/blob/HEAD/CONTRIBUTING.md#L1` })
  expect(targetRow(w.db, 1).state).toBe('refused')
  expect(maybe(w.root, 1, 'ask.md')).not.toContain('## Ask first')
})

test('D3 an unstated stance holds for the ceo with the draft', () => {
  const w = world()
  expect(measure(w.db, w.root, planOf(w.db, 1), widget('Run the tests.\n'))).toMatchObject({ outcome: 'pass', held: true })
  expect(planRows(w.db).find((r) => r.id === 1)).toMatchObject({ state: 'blocked_on_ceo', held_by: 'ceo', held_why: 'ai stance unstated' })
  expect(maybe(w.root, 1, 'ask.md')).toMatch(/\n- ai stance: unstated — .*\n\n## Ask first\n\nDraft for the CEO to post on https:\/\/github\.com\/acme\/widget\/issues\/12;/)
})

test('D4 once the ceo returns it, the unstated plan passes', () => {
  const w = world()
  measure(w.db, w.root, planOf(w.db, 1), widget('Run the tests.\n'))
  returnToLane(w.db, 1, 'ceo')
  expect(measure(w.db, w.root, planOf(w.db, 1), widget('Run the tests.\n'))).toEqual({ outcome: 'pass', spans: [],
    note: 'acme/widget#12 warm; ai stance: unstated — no statement in 1 files, 0 maintainer comments, 1 outside merges in 90 days' })
  expect(maybe(w.root, 1, 'ask.md')).not.toContain('## Ask first')
})

test('a Ledger target passes step 0 with the ledger-rig line', () => {
  const w = world()
  expect(measure(w.db, w.root, planOf(w.db, 1), widget('Run the tests.\n', 'Two Ledgers cannot sign at once.'))).toMatchObject({ outcome: 'pass' })
  expect(targetRow(w.db, 1).state).not.toBe('parked')
  expect(maybe(w.root, 1, 'ask.md')).toContain('\n- hardware: ledger — caliperforge/ledger-rig (action: caliperforge/ledger-rig@v0); '
    + 'limits: Linux hidraw only; not physical USB or macOS IOKit — https://github.com/acme/widget/issues/12\n')
})

test('a Trezor target parks at step 0 and is measured again', () => {
  const w = world()
  const read = widget('Run the tests.\n', 'Two Trezor devices cannot sign at once.')
  const note = 'hardware: Trezor — https://github.com/acme/widget/issues/12'
  expect(measure(w.db, w.root, planOf(w.db, 1), read)).toMatchObject({ outcome: 'refuse', held: true, note })
  expect(targetRow(w.db, 1).state).toBe('parked')
  logged(w.db, { plan: 1, kind: 'measure', actor: mapOf('pr_path').at(0).runs, outcome: 'refuse', message: note, pointer: null, run: null })
  expect(blocked(w.db, planOf(w.db, 1))).toBeNull()
  expect(measure(w.db, w.root, planOf(w.db, 1), read)).toMatchObject({ outcome: 'refuse', held: true, note, quiet: true })
})

const TREZOR = 'hardware: Trezor — https://github.com/acme/widget/issues/12'
const trezor = widget('Run the tests.\n', 'Two Trezor devices cannot sign at once.')
const keystone = widget('Run the tests.\n', 'Two Keystone devices cannot sign at once.')
const no = (): never => { throw new Error('not in this test') }
const offline: Wire = { send: no, open: no, close: no, runs: no, comment: no, review: no, file: no, merged: issues() }

/** Step 0 as `stepped()` fires it: an outcome that is not quiet logs its `measure` event. */
function fire(w: World, read: Read): void {
  const got = measure(w.db, w.root, planOf(w.db, 1), read)
  if (got.quiet !== true) logged(w.db, { plan: 1, kind: 'measure', actor: 'measure', outcome: 'refuse', message: got.note, pointer: null, run: null })
}

function raised(): World {
  const w = world()
  for (let n = 0; n < PARKS; n += 1) fire(w, trezor)
  return w
}

test('three alike step-0 parks wake the director once', async () => {
  const w = world()
  fire(w, trezor)
  fire(w, trezor)
  expect(maybe(w.root, 1, 'parks.txt')).toBe(`2\n${TREZOR}`)
  measure(w.db, w.root, planOf(w.db, 1), widget('Run the tests.\n', 'Two Ledgers cannot sign at once.'))
  expect(maybe(w.root, 1, 'parks.txt')).toBeNull()
  const r = raised()
  expect(planOf(r.db, 1).wait_reason).toBe('target_parked')
  expect(eventsOf(r.db, 1, 'parked')).toEqual([{ actor: 'measure', outcome: 'escalate', message: TREZOR }])
  expect(blocked(r.db, planOf(r.db, 1))).toBe('target_parked')
  for (let n = 0; n < 2; n += 1) await woke(r.db, r.root, stub(''), new Date(), () => undefined, offline)
  expect(eventsOf(r.db, 1, 'director')).toHaveLength(1)
  expect(blocked(r.db, planOf(r.db, 1))).toBe('target_parked')
})

test('a broken run of park notes raises nothing', () => {
  const w = world()
  for (const read of [trezor, trezor, keystone, keystone, trezor, trezor]) fire(w, read)
  expect(eventsOf(w.db, 1, 'parked')).toEqual([])
  expect(blocked(w.db, planOf(w.db, 1))).toBeNull()
})

test('a coo retry or a newer accounts row ends the raise', () => {
  const w = raised()
  logged(w.db, { plan: 1, kind: 'director', actor: 'director', outcome: 'pass', message: 'left alone', pointer: null, run: null })
  expect(blocked(w.db, planOf(w.db, 1))).toBe('target_parked')
  logged(w.db, { plan: 1, kind: 'retry', actor: 'coo', outcome: 'pass', message: 'step 0', pointer: null, run: null })
  expect(blocked(w.db, planOf(w.db, 1))).toBeNull()
  const m = raised()
  addAccount(m.db, { id: 2, repo: 'acme/widget', measured_at: new Date(Date.now() + 86400000).toISOString().slice(0, 10), maintainers: 2, doors: 1,
    last_outsider_merge: null, open_pr_age_p50_days: 3, cross_repo_activity: 4, pulse: 'cold', evidence: 'https://github.com/acme/widget' })
  expect(blocked(m.db, planOf(m.db, 1))).toBeNull()
})

test('a Fixes # CONTRIBUTING gives the plan issue_ref Fixes', () => {
  const w = world()
  measure(w.db, w.root, planOf(w.db, 1), widget('Start the PR body with Fixes #<n>.\n'))
  expect(profile(w.root, 'acme/widget', 1)?.issue_ref).toBe('Fixes')
})

test('an AI disclosure line gives the plan the disclosure', () => {
  const w = world()
  measure(w.db, w.root, planOf(w.db, 1), widget('Disclose any AI tools you used.\n'))
  expect(profile(w.root, 'acme/widget', 1)?.disclosure).toBe('This change was written with AI assistance and reviewed by a person before it was opened.')
})

test('a CONTRIBUTING with neither rule sets neither', () => {
  const w = world()
  measure(w.db, w.root, planOf(w.db, 1), widget('Run the tests.\n'))
  expect(maybe(w.root, 1, 'profile.yml')).toBe('{}\n')
  expect(profile(w.root, 'acme/widget', 1)).toEqual({})
})
