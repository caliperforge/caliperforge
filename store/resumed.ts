import type { Db } from './index.ts'
import { SENT } from './refusals.ts'

/** The plan's refusals since a signal last reopened it or a ceo or coo last returned or retried it, newest first, cleared or not, blips left out. */
export function sinceResumed(db: Db, plan: number): { step: number; span: string | null; note: string | null }[] {
  return db.prepare(`SELECT step, span, note FROM refusals WHERE plan = ? AND blip = 0 AND julianday(at) > max(${SENT("'ceo', 'coo'")},
    coalesce((SELECT max(julianday(e.at)) FROM events e WHERE e.plan = ? AND e.kind = 'reopened'), 0)) ORDER BY id DESC`)
    .all(plan, plan, plan) as { step: number; span: string | null; note: string | null }[]
}
