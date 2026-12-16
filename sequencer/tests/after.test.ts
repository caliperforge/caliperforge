import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Read } from '../../cli/gh.ts'
import { gates } from '../../store/approvals.ts'
import { pushedRow } from '../../store/deliverables.ts'
import { addRule, migrate, open } from '../../store/index.ts'
import { addPart } from '../../store/parts.ts'
import { addPlan, advance, end, planById, planRows, PlanRow } from '../../store/plans.ts'
import { recordListing } from '../../store/tickets.ts'
import { released } from '../fixer.ts'
import { fireSeat } from '../seat.ts'
import { maybe, planDir, put, srcDir } from '../workspace.ts'
import { early, kernel, measure } from '../steps.ts'
import { at } from '../../templates/pr-path.ts'
import type { Provider } from '../../providers/kind.ts'

const repo = join(import.meta.dirname, '../..')
const home = 'caliperforge/caliperforge'
const now = new Date('2026-09-28T09:00:00.000Z')

function listing(number: number, body: string, closedAt: string | null = null, stateReason: string | null = null) {
  return { number, title: `t${String(number)}`, body, url: `https://github.com/${home}/issues/${String(number)}`,
    labels: [{ name: 'lane:machine' }], createdAt: '2026-09-27', closedAt, stateReason }
}

function seeded(first: { state: PlanRow['state']; closedAt?: string; template?: PlanRow['template'] } | null, body = 'second\n\nAfter: #1\n') {
  const db = open(':memory:')
  migrate(db, join(repo, 'schema'))
  db.exec("INSERT INTO pipes (id, name, enabled, window_start, window_end, max_concurrent) VALUES (99, 'after', 1, '00:00', '23:59', 2)")
  recordListing(db, home, [listing(1, 'first', first?.closedAt ?? null), listing(2, body)], false)
  const plan = (no: number, state: PlanRow['state'], template: PlanRow['template'] = 'pr_path') => addPlan(db, { pipe_id: 99, target_id: null, template, state,
    queued_at: '2026-09-28', lane: 'machine', seat: 'typescript_specialist', origin: `https://github.com/${home}/issues/${String(no)}`, step: 0 })
  const one = first === null ? null : plan(1, first.state, first.template)
  const two = plan(2, 'running')
  return { db, root: mkdtempSync(join(tmpdir(), 'cf-after-')), one, two, plan }
}

const viewed = (labels: readonly string[]): Read => (args) => {
  if (args.slice(0, 3).join(' ') !== 'issue view 1') throw new Error(`no fixture for ${args.join(' ')}`)
  return { number: 1, title: 't1', body: 'first', url: `https://github.com/${home}/issues/1`, labels: labels.map((name) => ({ name })) }
}

type Db = ReturnType<typeof open>
const row = (db: Db, id: number) => {
  const r = planRows(db).find((p) => p.id === id)
  return { state: r?.state, step: r?.step, waits_on: r?.waits_on, held_by: r?.held_by, held_why: r?.held_why }
}
const plan = planById
const pushed = (db: Db, id: number) => {
  addRule(db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: '0'.repeat(64), loaded_at: '2026-09-28' })
  pushedRow(db, { plan: id, step: 6, seat: 'typescript_specialist', diff_digest: 'd'.repeat(64),
    evidence: `https://github.com/${home}/pull/1` }, gates(db, id, 'd'.repeat(64)))
}
const part = (db: Db, parent: number | null, no: number, state: PlanRow['state'] | null) => {
  const url = `https://github.com/${home}/issues/${String(no)}`
  const id = state === null ? null : addPlan(db, { pipe_id: 99, target_id: null, template: 'pr_path', state,
    queued_at: '2026-09-28', lane: 'machine', seat: 'typescript_specialist', origin: url, step: 0 })
  addPart(db, { parent: parent ?? 0, n: no, url, title: `t${String(no)}`, body: '', plan: id })
  return id
}

test('D1 an After issue in flight waits on its plan at step 0', () => {
  const { db, root, one, two } = seeded({ state: 'running' })
  expect(measure(db, root, plan(db, two))).toMatchObject({ outcome: 'pass', held: true, spans: ['#1'] })
  expect(row(db, two)).toMatchObject({ state: 'blocked_on_ceo', step: 0, waits_on: one })
  expect(maybe(root, two, 'parked.md')).toContain('#1')
})

test('D2 back to its lane once After lands, then passes measure', () => {
  const { db, root, one, two } = seeded({ state: 'running' })
  measure(db, root, plan(db, two))
  end(db, one ?? 0, 'done')
  pushed(db, one ?? 0)
  released(db, root, now, () => undefined)
  expect(row(db, two)).toMatchObject({ state: 'queued', step: 0, waits_on: null })
  const again = measure(db, root, plan(db, two))
  expect(again.outcome).toBe('pass')
  expect(again.held).toBeUndefined()
})

test('D4 an After done with no push waits for the push', () => {
  const { db, root, one, two } = seeded({ state: 'done' })
  expect(measure(db, root, plan(db, two))).toMatchObject({ outcome: 'pass', held: true, spans: ['#1'] })
  expect(row(db, two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: one, held_by: 'coo',
    held_why: `waits for #1, plan ${String(one)}, to land` })
  released(db, root, now, () => undefined)
  expect(row(db, two)).toMatchObject({ state: 'blocked_on_ceo', waits_on: one })
  pushed(db, one ?? 0)
  released(db, root, now, () => undefined)
  expect(row(db, two)).toMatchObject({ state: 'queued', step: 0, waits_on: null })
})

test('D3 an After closed unlanded or planless holds for the COO', () => {
  const closed = seeded({ state: 'halted', closedAt: '2026-09-28' })
  expect(measure(closed.db, closed.root, plan(closed.db, closed.two)).held).toBe(true)
  expect(row(closed.db, closed.two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: null, held_by: 'coo',
    held_why: `#1 closed without plan ${String(closed.one)} landing` })
  expect(maybe(closed.root, closed.two, 'parked.md')).toBeNull()
  const shut = seeded(null)
  recordListing(shut.db, home, [listing(1, 'first', '2026-09-28')], false)
  const unlisted = seeded(null)
  recordListing(unlisted.db, home, [listing(2, 'second\n\nAfter: #1\n')], true)
  const unlabelled = seeded(null)
  for (const [{ db, root, two }, labels] of [[shut, ['lane:machine']], [unlisted, ['lane:machine']], [unlabelled, []]] as const) {
    expect(measure(db, root, plan(db, two), viewed(labels)).held).toBe(true)
    expect(row(db, two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: null, held_by: 'coo', held_why: '#1 has no plan' })
    expect(maybe(root, two, 'parked.md')).toBeNull()
    expect(planRows(db).map((p) => p.id)).toEqual([two])
  }
})

test("an After closed completed releases a refused plan's waiter", () => {
  const done = seeded({ state: 'refused', closedAt: '2026-09-28' })
  recordListing(done.db, home, [listing(1, 'first', '2026-09-28', 'COMPLETED')], false)
  const measured = measure(done.db, done.root, plan(done.db, done.two))
  expect(measured.outcome).toBe('pass')
  expect(measured.held).toBeUndefined()
  expect(row(done.db, done.two)).toMatchObject({ waits_on: null, held_by: null })
  const dropped = seeded({ state: 'refused', closedAt: '2026-09-28' })
  recordListing(dropped.db, home, [listing(1, 'first', '2026-09-28', 'NOT_PLANNED')], false)
  expect(measure(dropped.db, dropped.root, plan(dropped.db, dropped.two)).held).toBe(true)
  expect(row(dropped.db, dropped.two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: null, held_by: 'coo',
    held_why: `#1 closed without plan ${String(dropped.one)} landing` })
})

test('a planless open After is queued as a plan and waited on', () => {
  const { db, root, two } = seeded(null)
  expect(measure(db, root, plan(db, two), viewed(['lane:machine']))).toMatchObject({ outcome: 'pass', held: true, spans: ['#1'] })
  const one = planRows(db).find((p) => p.origin === `https://github.com/${home}/issues/1`)
  expect(one).toMatchObject({ state: 'queued', lane: 'machine' })
  expect(row(db, two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: one?.id, held_by: 'coo',
    held_why: `waits for #1, plan ${String(one?.id)}, to land` })
})

test('D1 an After done fire plan passes measure unheld', () => {
  const { db, root, two } = seeded({ state: 'done', template: 'fire' })
  const measured = measure(db, root, plan(db, two))
  expect(measured.outcome).toBe('pass')
  expect(measured.held).toBeUndefined()
  expect(row(db, two)).toMatchObject({ waits_on: null, held_by: null })
})

test('a split After whose parts landed or completed is met', () => {
  const { db, root, one, two } = seeded({ state: 'done' })
  pushed(db, part(db, one, 3, 'done') ?? 0)
  part(db, one, 4, 'done')
  recordListing(db, home, [listing(4, 'fourth', '2026-09-28', 'COMPLETED')], false)
  const measured = measure(db, root, plan(db, two))
  expect(measured.outcome).toBe('pass')
  expect(measured.held).toBeUndefined()
  expect(row(db, two)).toMatchObject({ waits_on: null, held_by: null })
})

test('a split After waits on an open part, else holds for the COO', () => {
  const open = seeded({ state: 'done' })
  const three = part(open.db, open.one, 3, 'queued')
  expect(measure(open.db, open.root, plan(open.db, open.two)).held).toBe(true)
  expect(row(open.db, open.two)).toMatchObject({ waits_on: three, held_why: `waits for #3 (part of #1), plan ${String(three)}, to land` })
  for (const [state, closedAt, reason] of [['done', null, null], ['done', '2026-09-28', 'NOT_PLANNED'], [null, null, null]] as const) {
    const { db, root, one, two } = seeded({ state: 'done' })
    part(db, one, 3, state)
    recordListing(db, home, [listing(3, 'third', closedAt, reason)], false)
    expect(measure(db, root, plan(db, two)).held).toBe(true)
    expect(row(db, two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: null, held_by: 'coo',
      held_why: '#1 split, and no open part of it has a plan' })
  }
})

test('D3 an After refused fire plan holds for the COO', () => {
  const { db, root, one, two } = seeded({ state: 'refused', template: 'fire' })
  expect(measure(db, root, plan(db, two)).held).toBe(true)
  expect(row(db, two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: null, held_by: 'coo',
    held_why: `#1's plan ${String(one)} ended refused` })
})

const unfired: Provider = { name: 'claude-agent-sdk', fire: () => Promise.reject(new Error('the builder fired')) }

const briefed = (s: ReturnType<typeof seeded>) => {
  put(s.root, s.two, 'issue.md', '# second\n\nAfter: #1\n')
  put(s.root, s.two, 'base.sha', 'abc\n')
  mkdirSync(srcDir(s.root, s.two), { recursive: true })
  return fireSeat(s.db, s.root, plan(s.db, s.two), at(2), unfired)
}

test('a brief After in flight sends the build back to wait on it', async () => {
  const s = seeded({ state: 'running' }, 'second')
  expect(await briefed(s)).toMatchObject({ outcome: 'pass', rewind: 0, spans: ['#1'] })
  expect(existsSync(join(planDir(s.root, s.two), 'src'))).toBe(false)
  expect(maybe(s.root, s.two, 'base.sha')).toBeNull()
  expect(measure(s.db, s.root, plan(s.db, s.two))).toMatchObject({ held: true, spans: ['#1'] })
  expect(row(s.db, s.two)).toMatchObject({ waits_on: s.one, held_why: `waits for #1, plan ${String(s.one)}, to land` })
})

test('a brief After with no plan is never built', async () => {
  const s = seeded(null, 'second')
  expect(await briefed(s)).toMatchObject({ rewind: 0, spans: ['#1'], note: '#1 has no plan' })
  expect(measure(s.db, s.root, plan(s.db, s.two)).held).toBe(true)
  expect(row(s.db, s.two)).toMatchObject({ waits_on: null, held_by: 'coo', held_why: '#1 has no plan' })
})

test('a landed brief After lets the build fire', () => {
  const { db, root, one, two } = seeded({ state: 'done' }, 'second')
  pushed(db, one ?? 0)
  put(root, two, 'issue.md', '# second\n\nAfter: #1\n')
  expect(early(db, root, plan(db, two))).toBeNull()
})

const railed = (s: ReturnType<typeof seeded>) => {
  advance(s.db, plan(s.db, s.two), 3)
  put(s.root, s.two, 'issue.md', '# second\n\n## Answer from the director (2026-09-28)\n\nAfter: #1\n')
  put(s.root, s.two, 'base.sha', 'abc\n')
  mkdirSync(srcDir(s.root, s.two), { recursive: true })
  return kernel(s.db, s.root, plan(s.db, s.two))
}

test('a ruled After at the rails sends the job back to wait on it', () => {
  const s = seeded({ state: 'running' }, 'second')
  expect(railed(s)).toMatchObject({ outcome: 'pass', rewind: 0, spans: ['#1'] })
  expect(existsSync(join(planDir(s.root, s.two), 'src'))).toBe(false)
  expect(maybe(s.root, s.two, 'base.sha')).toBeNull()
  expect(measure(s.db, s.root, plan(s.db, s.two))).toMatchObject({ held: true, spans: ['#1'] })
  expect(row(s.db, s.two)).toMatchObject({ waits_on: s.one, held_why: `waits for #1, plan ${String(s.one)}, to land` })
})

test('a ruled After with no plan at the rails holds for the COO', () => {
  const s = seeded(null, 'second')
  expect(railed(s)).toMatchObject({ rewind: 0, spans: ['#1'], note: '#1 has no plan' })
  expect(measure(s.db, s.root, plan(s.db, s.two)).held).toBe(true)
  expect(row(s.db, s.two)).toMatchObject({ waits_on: null, held_by: 'coo', held_why: '#1 has no plan' })
})

test('a ruled ask After gates beside an earlier one', () => {
  const { db, root, one, two, plan: add } = seeded({ state: 'running' }, 'second')
  put(root, two, 'ask.md', '# second\n\nAfter: #9\n\n## Ruling\n\nAfter: #1\n')
  expect(measure(db, root, plan(db, two))).toMatchObject({ held: true, spans: ['#9'] })
  const nine = add(9, 'done')
  pushed(db, nine)
  expect(measure(db, root, plan(db, two))).toMatchObject({ held: true, spans: ['#1'] })
  expect(row(db, two)).toMatchObject({ waits_on: one })
})

test('D4 an After refused leaves its reason with the COO', () => {
  const { db, root, one, two } = seeded({ state: 'running' })
  measure(db, root, plan(db, two))
  end(db, one ?? 0, 'refused')
  released(db, root, now, () => undefined, () => { throw new Error('no gh in this test') })
  expect(row(db, two)).toEqual({ state: 'blocked_on_ceo', step: 0, waits_on: null, held_by: 'coo',
    held_why: `plan ${String(one)}, which this job waits on, ended refused` })
})
