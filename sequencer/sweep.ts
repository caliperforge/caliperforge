import { createHash } from 'node:crypto'
import { z } from 'zod'
import { type Read, turned } from '../cli/gh.ts'
import { alerter, type Post } from '../cli/watch.ts'
import type { Provider } from '../providers/kind.ts'
import { logged, loggedSince } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { clear as unlease, take } from '../store/leases.ts'
import { planById, PlanRow, planRows } from '../store/plans.ts'
import { offered, unmoved } from '../store/stops.ts'
import { refusedSince, setTargetState } from '../store/targets.ts'
import { applying, cooLite, free, heldAt } from './director.ts'
import { WIRE, type Wire } from './push.ts'
import { cause } from './unpolled.ts'
import { drop, put, tried } from './workspace.ts'

const PARKED_FOR = 6 * 3_600_000
const REFUSED_FOR = 14 * 86_400_000
const RULES: Record<string, string> = { 'their.work': 'sequencer/theirs.ts' }

const Row = PlanRow.pick({ id: true, state: true, step: true })
  .extend({ waits_on: z.int().nullable(), held_until: z.string().nullable(), held_why: z.string().nullable() })

type Row = z.infer<typeof Row>

interface Item { plan: number; line: string; digest: string }

interface Lift { target: number | null; line: string; digest: string }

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

function lifts(db: Db, root: string, now: Date, read: Read): Lift[] {
  return refusedSince(db, new Date(now.getTime() - REFUSED_FOR).toISOString()).flatMap((r): Lift[] => {
    const named = `target ${String(r.id)} (${r.repo}#${String(r.issue_no)}`
    try {
      const why = changed(root, RULES[r.reason], r.at) ?? turned(r.repo, r.issue_no, r.at, read)
      return why === null ? [] : [{ target: r.id, line: `${named}, refused ${r.reason} at ${r.at}): ${why}`,
        digest: createHash('sha256').update(JSON.stringify(r) + why).digest('hex') }]
    } catch (error) {
      const line = `${named}): events unread: ${cause(error)}`
      logged(db, { plan: null, kind: 'sweep', actor: 'gh', outcome: 'refuse', message: line, pointer: null, run: null }, now.toISOString())
      return [{ target: null, line, digest: '' }]
    }
  })
}

function changed(root: string, file: string | undefined, at: string): string | null {
  if (file === undefined) return null
  const on = tried(root, ['log', '-1', '--format=%cI', 'refs/remotes/origin/main', '--', file])?.trim() ?? ''
  return Date.parse(on) > Date.parse(at) ? `${file} changed on main at ${on}` : null
}

export async function sweep(db: Db, root: string, provider: Provider, now: Date, post: Post = alerter(), wire: Wire = WIRE): Promise<void> {
  if (loggedSince(db, 'sweep', new Date(now.getTime() - 3_600_000).toISOString())) return
  const items = still(db, root, now)
  const lifted = lifts(db, root, now, wire.merged)
  const lines = [...items, ...lifted].map((i) => i.line)
  const at = now.toISOString()
  logged(db, { plan: null, kind: 'sweep', actor: 'director', outcome: 'pass', message: lines.length === 0 ? '0 plans have not moved' : lines.join('\n'), pointer: null, run: null }, at)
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
  for (const lift of lifted.filter((l) => l.target !== null && !offered(db, null, l.digest, now))) {
    if (free(db, now) !== null) return
    logged(db, { plan: null, kind: 'sweep', actor: 'director', outcome: 'pass', message: lift.line, pointer: lift.digest, run: null }, at)
    const apply = applying(db)
    if (apply) setTargetState(db, lift.target, 'ready')
    logged(db, { plan: null, kind: 'director', actor: 'director', outcome: apply ? 'pass' : 'needs_coo',
      message: `${apply ? 'lift' : 'proposes lift'}: ${lift.line}`, pointer: null, run: null }, at)
  }
}
