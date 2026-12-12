import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { waiting, type PlanRow } from '../store/plans.ts'
import { drop, maybe, put } from './workspace.ts'

/** Counts step-0 firings, not ticks. */
export const PARKS = 3

/** The `PARKS`th step 0 in a row to park on the same note waits on the director once, and the count starts again. */
export function raised(db: Db, root: string, plan: PlanRow, park: string, span: string): void {
  const [count = '0', ...note] = (maybe(root, plan.id, 'parks.txt') ?? '').split('\n')
  const n = note.join('\n') === park ? Number(count) + 1 : 1
  if (n < PARKS) {
    put(root, plan.id, 'parks.txt', `${String(n)}\n${park}`)
    return
  }
  waiting(db, [{ plan: plan.id, why: 'target_parked' }])
  logged(db, { plan: plan.id, kind: 'parked', actor: 'measure', outcome: 'escalate', message: park, pointer: span, run: null })
  drop(root, plan.id, 'parks.txt')
}
