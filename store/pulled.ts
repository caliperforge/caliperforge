import type { Db } from './index.ts'

/** The deliverable row whose push opened the plan's pull request, or null. */
export function openedRow(db: Db, plan: number): number | null {
  const row = db.prepare("SELECT id FROM deliverables WHERE plan_id = ? AND state = 'pushed' AND evidence GLOB 'https://*/pull/*' ORDER BY id LIMIT 1")
    .get(plan) as { id: number } | undefined
  return row?.id ?? null
}
