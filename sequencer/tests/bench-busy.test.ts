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

test('plans and decisions refuse bench_score_busy', () => {
  const db = two()
  const why = 'bench_score_busy' as Wait
  expect(() => { waiting(db, [{ plan: 2, why }]) }).toThrow(/CHECK constraint/)
  expect(() => decided(db, { plan: 2, step: 2, wait_reason: why, verb: 'next', why: 'x', evidence: null, tokens: 0 })).toThrow(/CHECK constraint/)
  expect(planById(db, 2).wait_reason).toBeNull()
  expect(decisions(db, 2)).toEqual([])
})

test('plans and decisions refuse bench_night', () => {
  const db = two()
  const why = 'bench_night' as Wait
  expect(() => { waiting(db, [{ plan: 2, why }]) }).toThrow(/CHECK constraint/)
  expect(() => decided(db, { plan: 2, step: 2, wait_reason: why, verb: 'next', why: 'x', evidence: null, tokens: 0 })).toThrow(/CHECK constraint/)
  expect(planById(db, 2).wait_reason).toBeNull()
  expect(decisions(db, 2)).toEqual([])
})

test('D5 an unknown wait reason is refused by both tables', () => {
  const db = two()
  const why = 'bench_score_issue_busy' as Wait
  expect(() => { waiting(db, [{ plan: 2, why }]) }).toThrow(/CHECK constraint/)
  expect(() => decided(db, { plan: 2, step: 2, wait_reason: why, verb: 'next', why: 'x', evidence: null, tokens: 0 })).toThrow(/CHECK constraint/)
})
