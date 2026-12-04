import type { Db } from '../store/index.ts'
import { waitingOnCi } from '../store/now.ts'
import { underCap, type PipeRow, type PlanRow } from '../store/plans.ts'
import { mapOf } from './steps.ts'

/** `underCap`, after the running jobs at the rails waiting only on their own GitHub run: each is stepped to poll it and holds no slot. */
export function polling(db: Db, pipe: PipeRow, plans: PlanRow[], leased: Set<number>): PlanRow[] {
  const ci = new Set(waitingOnCi(db))
  const polls = (p: PlanRow): boolean => ci.has(p.id) && p.state === 'running' && !leased.has(p.id)
    && mapOf(p.template).at(p.step).name === 'rails'
  return [...plans.filter(polls), ...underCap(pipe, plans.filter((p) => !polls(p)), leased)]
}
