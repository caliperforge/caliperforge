import type { Event } from './events.ts'
import type { Db } from './index.ts'

export function lastOf(db: Db, actor: string, pointer: string): Pick<Event, 'kind' | 'message'> | undefined {
  return db.prepare('SELECT kind, message FROM events WHERE actor = ? AND pointer = ? ORDER BY id DESC LIMIT 1')
    .get(actor, pointer) as Pick<Event, 'kind' | 'message'> | undefined
}

/** Logs `e` unless the newest event of its actor and pointer is of its kind and agrees with it on ending in `suffix`; 0 when it does not. */
export function loggedOnce(db: Db, e: Event, suffix: string): number {
  const { changes, lastInsertRowid } = db.prepare(`INSERT INTO events (plan, kind, actor, outcome, message, pointer, run) SELECT ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM (SELECT kind, message FROM events WHERE actor = ? AND pointer = ? ORDER BY id DESC LIMIT 1)
      WHERE kind = ? AND (substr(message, -length(?)) = ?) = ?)`)
    .run(e.plan, e.kind, e.actor, e.outcome, e.message, e.pointer, e.run, e.actor, e.pointer, e.kind, suffix, suffix, e.message.endsWith(suffix) ? 1 : 0)
  return changes === 0 ? 0 : Number(lastInsertRowid)
}
