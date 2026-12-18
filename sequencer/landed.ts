import { deliverablesOf } from '../store/deliverables.ts'
import { refiled } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { partsOf } from '../store/parts.ts'
import { newestOfOrigin, planById, type PlanRow } from '../store/plans.ts'
import type { Wire } from './push.ts'
import { mapOf } from './steps.ts'
import { get, srcDir } from './workspace.ts'

/** A `done` plan lands once its work is pushed, or once the plan behind the issue it was refiled to has; one on a template with no push step lands once `done`; a split one is `done` from the moment it splits, so it lands only when its own parts have. */
export function landed(db: Db, plan: number | null): boolean {
  if (plan === null) return false
  const row = planById(db, plan)
  if (row.state !== 'done') return false
  const parts = partsOf(db, plan)
  if (parts.length > 0) return parts.every((p) => landed(db, p.plan))
  if (!mapOf(row.template).steps.some((s) => s.name === 'push')) return true
  if (deliverablesOf(db, plan).some((d) => d.state === 'pushed')) return true
  const url = refiled(db, plan)
  const moved = url === null ? undefined : newestOfOrigin(db, url)
  return moved !== undefined && landed(db, moved.id)
}

/** Seeds our fork's `asm/<id>` at `base.sha`, over a stale seed when no part has landed on it; one already there is not sent again. */
export function seeded(db: Db, root: string, plan: PlanRow, wire: Wire): void {
  const base = get(root, plan.id, 'base.sha').trim()
  const branch = `refs/heads/asm/${String(plan.id)}`
  const tip = wire.at?.(srcDir(root, plan.id), branch)
  if (tip === base) return
  const stale = tip !== undefined && tip !== '' && !partsOf(db, plan.id).some((p) => landed(db, p.plan))
  wire.send(srcDir(root, plan.id), `${stale ? '+' : ''}${base}:${branch}`)
}
