import type { DeliverableRow, Proven } from '../store/deliverables.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import { opened, proven } from '../store/ready.ts'
import { waitsFor } from '../store/slot.ts'
import { hold } from './hold.ts'
import type { Outcome } from './kind.ts'

const PROOFS: [keyof Proven, string][] = [
  ['tests_pass', 'the rails'], ['byte_identical_elsewhere', 'the reviews'], ['bot_clean', 'the fork review'], ['target_warm', 'the parked target'],
]

/** An outside job only a person or an upstream merge moves: unproven, it stops for the director; behind a plan whose pull request is open, it is held on that plan. */
export function awaited(db: Db, root: string, plan: PlanRow, row: DeliverableRow): Outcome | null {
  if (!proven(db, plan)) {
    const names = PROOFS.filter(([key]) => row[key] === 0).map(([key, name]) => `${name} (${key})`).join(', ')
    return { outcome: 'needs_coo', spans: ['ready_proof'], note: `ready_proof: waits on ${names}; held for the director` }
  }
  const on = waitsFor(db, plan)
  const url = on === null ? null : opened(db, on)
  if (on === null || url === null) return null
  const why = `ready_proof: waits for plan ${String(on)}'s pull request ${url} to merge upstream`
  hold(db, root, plan.id, why, new Date(), on)
  return { outcome: 'pass', held: true, spans: ['fork.slot'], note: why }
}
