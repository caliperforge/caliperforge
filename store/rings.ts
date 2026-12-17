import type { Db } from './index.ts'
import { originRef } from './plans.ts'

interface Ringed { id: number; waits_on: number; origin: string | null; repo: string | null; issue_no: number | null }

/** Each closed ring of parked plans, once, from its lowest plan in wait order: none of them can ever move. */
export function rings(db: Db): { id: number; issue: string }[][] {
  const rows = new Map((db.prepare(`SELECT p.id, p.waits_on, p.origin, t.repo, t.issue_no
    FROM plans p LEFT JOIN targets t ON t.id = p.target_id
    WHERE p.state = 'blocked_on_ceo' AND p.waits_on IS NOT NULL ORDER BY p.id`).all() as Ringed[]).map((r) => [r.id, r]))
  const found: { id: number; issue: string }[][] = []
  for (const start of rows.keys()) {
    const walk: Ringed[] = []
    for (let r = rows.get(start); r !== undefined && !walk.includes(r); r = rows.get(r.waits_on)) walk.push(r)
    if (walk.at(-1)?.waits_on === start && walk.every((r) => r.id >= start)) found.push(walk.map((r) => ({ id: r.id, issue: issueOf(r) })))
  }
  return found
}

function issueOf(row: Ringed): string {
  const ref = originRef(row)
  if (ref !== null) return `${ref.repo}#${String(ref.no)}`
  return row.repo === null || row.issue_no === null ? '-' : `${row.repo}#${String(row.issue_no)}`
}
