import type { Db } from './index.ts'

/** The plan's newest `kind` event has no ceo or coo event after it, and no later day's measure of `repo`. */
export function stands(db: Db, plan: number, kind: string, repo: string): boolean {
  return db.prepare(`SELECT 1 FROM events r WHERE r.id = (SELECT max(id) FROM events WHERE plan = @plan AND kind = @kind)
    AND NOT EXISTS (SELECT 1 FROM events n WHERE n.plan = @plan AND n.id > r.id AND n.actor IN ('ceo', 'coo'))
    AND coalesce((SELECT julianday(max(measured_at)) FROM accounts WHERE repo = @repo), 0) <= julianday(r.at)`)
    .get({ plan, kind, repo }) !== undefined
}
