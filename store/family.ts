import type { Db } from './index.ts'

/** The tickets `ticketed()` filed within a day of `now` on the plan, its parent or a part of either, oldest first, for the span the plan's newest refusal names again after them. */
export function filed(db: Db, plan: number, now: Date): string[] {
  return db.prepare(`SELECT e.pointer FROM events e JOIN refusals f ON f.id = (SELECT max(id) FROM refusals WHERE plan = @plan AND blip = 0)
    WHERE e.kind = 'covered' AND e.actor = 'ticketed' AND e.message GLOB '*: filed' AND e.pointer IS NOT NULL
      AND e.plan IN (SELECT @plan UNION SELECT parent FROM parts WHERE plan = @plan
        UNION SELECT plan FROM parts WHERE parent IN (@plan, (SELECT parent FROM parts WHERE plan = @plan)))
      AND julianday(e.at) > julianday(@now, '-1 day') AND julianday(f.at) > julianday(e.at) AND f.span IS NOT NULL
      AND f.span = (SELECT g.span FROM refusals g WHERE g.plan = e.plan AND g.blip = 0
        AND julianday(g.at) <= julianday(e.at) ORDER BY g.id DESC LIMIT 1)
    ORDER BY e.id`).pluck().all({ plan, now: now.toISOString() }) as string[]
}
