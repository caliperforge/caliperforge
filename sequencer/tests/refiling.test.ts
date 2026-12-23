import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { file, LANE } from '../../cli/plan.ts'
import { gates } from '../../store/approvals.ts'
import { decisions } from '../../store/decisions.ts'
import { pushedRow } from '../../store/deliverables.ts'
import { logged, ofKind, runAt } from '../../store/events.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { planById, planRows } from '../../store/plans.ts'
import { refusalAt } from '../../store/refusals.ts'
import { refiling } from '../refiling.ts'

const repo = join(import.meta.dirname, '../..')
const now = new Date('2026-09-27T09:00:00.000Z')
const FILED = 'https://github.com/caliperforge/caliperforge/issues/900'
const SAME = 'e'.repeat(64)
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString()
const plan7 = (db: Db) => planRows(db).find((p) => p.id === 7)

function refusedAfterFiling(landedAt: number, refusedAt: number) {
  const db = open(':memory:')
  migrate(db, join(repo, 'schema'))
  db.exec(readFileSync(join(repo, 'runner/tests/fixtures/waiting.sql'), 'utf8'))
  refusalAt(db, 7, 0, hoursAgo(30), SAME)
  logged(db, { plan: 7, kind: 'director', actor: 'director', outcome: 'pass', message: 'file: the tick counts a turn twice', pointer: FILED, run: null }, hoursAgo(29))
  const ticket = file(db, 'coo', 'internal', 'machine', LANE.machine.seat, FILED, 0)
  db.exec(`UPDATE plans SET state = 'done' WHERE id = ${String(ticket)}`)
  pushedRow(db, { plan: ticket, step: 6, seat: 'typescript_specialist', diff_digest: 'c'.repeat(64),
    evidence: 'https://github.com/caliperforge/caliperforge/commit/9885dc03' }, gates(db, ticket, 'c'.repeat(64)))
  logged(db, { plan: ticket, kind: 'push', actor: 'push', outcome: 'pass', message: 'pushed', pointer: null, run: null }, hoursAgo(landedAt))
  const run = runAt(db, 7, 0, 'typescript_specialist', hoursAgo(refusedAt))
  refusalAt(db, 7, 0, hoursAgo(refusedAt), SAME)
  const why = refiling(db, mkdtempSync(join(tmpdir(), 'cf-refiling-')), planById(db, 7), now)
  return { db, run, why }
}

test('a refusal before the ticket landed is no repeat', () => {
  const { db, why } = refusedAfterFiling(2, 10)
  expect(why).toBeNull()
  expect(plan7(db)?.held_by).toBeNull()
  expect(ofKind(db, 'covered')).toEqual([])
})

test('a refusal after the ticket landed holds for the coo', () => {
  const { db, why } = refusedAfterFiling(10, 1)
  expect(plan7(db)).toMatchObject({ held_by: 'coo', held_why: why })
  expect(decisions(db, 7).map(({ verb }) => verb)).toEqual(['ask_coo'])
  expect(ofKind(db, 'covered').map(({ actor, outcome }) => ({ actor, outcome }))).toEqual([{ actor: 'refiling', outcome: 'refuse' }])
})

test('the hold names the run and when the ticket landed', () => {
  const { run, why } = refusedAfterFiling(10, 1)
  expect(why).toBe(`repeat: ${FILED} landed for this refusal as 9885dc03, and run ${String(run)} was refused the same way after it landed at 2026-09-26T23:00:00Z`)
})
