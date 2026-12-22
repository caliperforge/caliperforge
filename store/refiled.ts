import type { Db } from './index.ts'

/** The origin of the plan whose newest `refiled` event, or `cf gh refile` note, names `url`: the issue `url` was moved from. */
export function refiledFrom(db: Db, url: string): string | null {
  const origin = db.prepare(`SELECT p.origin FROM events e JOIN plans p ON e.plan = p.id
    WHERE (e.kind = 'refiled' OR e.message LIKE 'cf gh refile %: https://%') AND substr(' ' || e.message, -length(?) - 1) = ' ' || ?
    ORDER BY e.id DESC LIMIT 1`).pluck().get(url, url) as string | null | undefined
  return origin ?? null
}
