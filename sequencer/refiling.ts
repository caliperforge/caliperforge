import { decided } from '../store/decisions.ts'
import { deliverablesOf } from '../store/deliverables.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { held, newestOfOrigin, type PlanRow } from '../store/plans.ts'
import { refusedAgain } from '../store/refusals.ts'
import { stop } from './fixed.ts'
import { landed } from './landed.ts'
import type { Wire } from './push.ts'
import { repeated } from './ticket.ts'

/** Holds the plan for the coo when a ticket the director filed on it within 2 days landed and the refusal it was filed for came back. */
export function refiling(db: Db, root: string, plan: PlanRow, now: Date): string | null {
  const hit = refusedAgain(db, plan.id, now).map((r) => ({ ...r, ticket: newestOfOrigin(db, r.url)?.id })).find((r) => landed(db, r.ticket ?? null))
  if (hit?.ticket === undefined) return null
  const sha = /\/commit\/([0-9a-f]{7,40})$/.exec(deliverablesOf(db, hit.ticket).find((d) => d.state === 'pushed')?.evidence ?? '')?.[1]
  const why = `repeat: ${hit.url} landed for this refusal${sha === undefined ? '' : ` as ${sha}`}, and run ${String(hit.run)} was refused the same way after it`
  db.transaction(() => {
    decided(db, { plan: plan.id, step: plan.step, wait_reason: 'blocked_on_ceo', verb: 'ask_coo', why, evidence: stop(root, plan.id), tokens: 0 })
    held(db, plan.id, 'coo', why)
    logged(db, { plan: plan.id, kind: 'covered', actor: 'refiling', outcome: 'refuse', message: why, pointer: hit.url, run: null })
  })()
  return why
}

/** The director's answer to a repeat before it is asked: a hold when its own landed ticket did not clear the refusal, else a ticket for the same stop on 3 plans. */
export function repeating(db: Db, root: string, plan: PlanRow, wire: Wire, now: Date): { outcome: 'pass' | 'needs_coo'; message: string; pointer?: string } | null {
  const again = refiling(db, root, plan, now)
  if (again !== null) return { outcome: 'needs_coo', message: `file: held for the coo, ${again}` }
  const filed = repeated(db, root, plan, wire, now)
  return filed === null ? null : { outcome: 'pass', message: `file: ${filed.why}`, pointer: filed.url }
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
