import { decided } from '../store/decisions.ts'
import type { Db } from '../store/index.ts'
import { held, newestOfOrigin, type PlanRow } from '../store/plans.ts'
import { refusedAgain } from '../store/refusals.ts'
import { stop } from './fixed.ts'
import { landed } from './landed.ts'

/** Holds the plan for the coo when a ticket the director filed on it within 2 days landed and the refusal it was filed for came back. */
export function refiling(db: Db, root: string, plan: PlanRow, now: Date): string | null {
  const hit = refusedAgain(db, plan.id, now).find((r) => landed(db, newestOfOrigin(db, r.url)?.id ?? null))
  if (hit === undefined) return null
  const why = `repeat: ${hit.url} landed for this refusal, and run ${String(hit.run)} was refused the same way after it`
  db.transaction(() => {
    decided(db, { plan: plan.id, step: plan.step, wait_reason: 'blocked_on_ceo', verb: 'ask_coo', why, evidence: stop(root, plan.id), tokens: 0 })
    held(db, plan.id, 'coo', why)
  })()
  return why
}

/** Holds the plan for the ceo when it reached its token ceiling again after the director sent it round. */
export function twice(db: Db, plan: PlanRow): string {
  const why = 'class 1, money beyond the job: it reached its token ceiling again after the director sent it round'
  db.transaction(() => {
    decided(db, { plan: plan.id, step: plan.step, wait_reason: 'token_ceiling', verb: 'ask_ceo', why, evidence: null, tokens: 0 })
    held(db, plan.id, 'ceo', why)
  })()
  return why
}
