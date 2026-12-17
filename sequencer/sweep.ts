import { createHash } from 'node:crypto'
import { z } from 'zod'
import { alerter, type Post } from '../cli/watch.ts'
import type { Provider } from '../providers/kind.ts'
import { logged, loggedSince } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { clear as unlease, take } from '../store/leases.ts'
import { planById, PlanRow, planRows } from '../store/plans.ts'
import { offered, unmoved } from '../store/stops.ts'
import { cooLite, free, heldAt } from './director.ts'
import { WIRE, type Wire } from './push.ts'
import { drop, put } from './workspace.ts'

const PARKED_FOR = 6 * 3_600_000

const Row = PlanRow.pick({ id: true, state: true, step: true })
  .extend({ waits_on: z.int().nullable(), held_until: z.string().nullable(), held_why: z.string().nullable() })

type Row = z.infer<typeof Row>

interface Item { plan: number; line: string; digest: string }

function still(db: Db, root: string, now: Date): Item[] {
  const rows = planRows(db).map((r) => ({ ...Row.parse(r), digest: createHash('sha256').update(JSON.stringify(r)).digest('hex') }))
  return unmoved(db, now).filter((u) => u.waits_on === null || Date.parse(heldAt(root, u.id) ?? u.moved) < now.getTime() - PARKED_FOR)
    .flatMap(({ id }) => rows.filter((r) => r.id === id))
    .map((r) => ({ plan: r.id, line: r.waits_on === null ? holdLine(r) : chain(rows, r.id), digest: r.digest }))
}

function named(row: Row): string {
  return `plan ${String(row.id)} (${row.state}, step ${String(row.step)})`
}

function holdLine(row: Row): string {
  return `${named(row)} held by coo until ${row.held_until ?? 'none'}: ${row.held_why ?? ''}`
}

function chain(rows: Row[], id: number, seen: number[] = []): string {
  const row = rows.find((r) => r.id === id)
  if (seen.includes(id)) return `plan ${String(id)}: a ring`
  if (row === undefined) return `plan ${String(id)}: no such plan`
  return row.waits_on === null ? named(row) : `${named(row)} → ${chain(rows, row.waits_on, [...seen, id])}`
}

export async function sweep(db: Db, root: string, provider: Provider, now: Date, post: Post = alerter(), wire: Wire = WIRE): Promise<void> {
  if (loggedSince(db, 'sweep', new Date(now.getTime() - 3_600_000).toISOString())) return
  const items = still(db, root, now)
  const at = now.toISOString()
  logged(db, { plan: null, kind: 'sweep', actor: 'director', outcome: 'pass', message: items.length === 0 ? '0 plans have not moved' : items.map((i) => i.line).join('\n'), pointer: null, run: null }, at)
  for (const item of items.filter((i) => !offered(db, i.plan, i.digest, now))) {
    if (free(db, now) !== null) return
    if (take(db, item.plan, now) === null) continue
    logged(db, { plan: item.plan, kind: 'sweep', actor: 'director', outcome: 'pass', message: item.line, pointer: item.digest, run: null }, at)
    try {
      put(root, item.plan, 'sweep.md', `${item.line}\n`)
      await cooLite(db, root, planById(db, item.plan), provider, now, post, wire)
    } finally {
      drop(root, item.plan, 'sweep.md')
      unlease(db, item.plan)
    }
  }
}
