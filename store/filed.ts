import type { Db } from './index.ts'

/** The step the plan's newest `resume_at` names once the plan it filed is done, until a return spends it. */
export function filedAt(db: Db, plan: number): number | undefined {
  return db.prepare(`SELECT CAST(substr(a.message, 6) AS INTEGER) FROM events a WHERE a.plan = ? AND a.kind = 'resume_at'
    AND a.id = (SELECT max(id) FROM events b WHERE b.plan = a.plan AND b.kind = 'resume_at')
    AND EXISTS (SELECT 1 FROM plans w WHERE w.origin = a.pointer AND w.state = 'done')
    AND NOT EXISTS (SELECT 1 FROM events c WHERE c.plan = a.plan AND c.kind = 'return' AND c.id > a.id)`).pluck().get(plan) as number | undefined
}
