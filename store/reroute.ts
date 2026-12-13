import type { Db } from './index.ts'
import type { PlanRow } from './plans.ts'

export function toBuild(db: Db, plan: number, parent: PlanRow, lane: string, seat: string): void {
  db.prepare(`UPDATE plans SET template = ?, pipe_id = ?, lane = ?, seat = ?, step = 0, state = 'queued', retries = 0, head_digest = NULL,
    wait_reason = NULL, waits_on = NULL, held_by = NULL, held_why = NULL, held_until = NULL WHERE id = ?`)
    .run(parent.template, parent.pipe_id, lane, seat, plan)
}
