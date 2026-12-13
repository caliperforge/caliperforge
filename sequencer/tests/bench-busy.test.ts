import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { decided, decisions } from '../../store/decisions.ts'
import type { Db } from '../../store/index.ts'
import { pipeNamed, planById, putPlan, waiting, type Wait } from '../../store/plans.ts'

function two(): Db {
  const db = fresh(join(import.meta.dirname, '../../schema'))
  for (const id of [1, 2]) {
    putPlan(db, { id, pipe_id: Number(pipeNamed(db, 'bench')?.id), target_id: null, template: 'bench', state: 'queued', queued_at: '2026-09-18T13:00:00.000Z', step: 2, retries: 0 })
  }
  return db
}

test('D5 plans and decisions store bench_score_busy', () => {
  const db = two()
  waiting(db, [{ plan: 2, why: 'bench_score_busy' }])
  expect(planById(db, 2).wait_reason).toBe('bench_score_busy')
  const row = { plan: 2, step: 2, wait_reason: 'bench_score_busy' as const, verb: 'next' as const, why: 'scores one at a time', evidence: null, tokens: 0 }
  decided(db, row)
  expect(decisions(db, 2)).toEqual([row])
})

test('plans and decisions store bench_night', () => {
  const db = two()
  waiting(db, [{ plan: 2, why: 'bench_night' }])
  expect(planById(db, 2).wait_reason).toBe('bench_night')
  const row = { plan: 2, step: 2, wait_reason: 'bench_night' as const, verb: 'next' as const, why: 'fuzzes at night', evidence: null, tokens: 0 }
  decided(db, row)
  expect(decisions(db, 2)).toEqual([row])
})

test('D5 an unknown wait reason is refused by both tables', () => {
  const db = two()
  const why = 'bench_score_issue_busy' as Wait
  expect(() => { waiting(db, [{ plan: 2, why }]) }).toThrow(/CHECK constraint/)
  expect(() => decided(db, { plan: 2, step: 2, wait_reason: why, verb: 'next', why: 'x', evidence: null, tokens: 0 })).toThrow(/CHECK constraint/)
})
