import type { Db } from './index.ts'
import { skipped } from './skipped.ts'

export interface Lease {
  plan: number
  pid: number
  taken_at: string
}

/** A won lease, and the pid it was taken over from. */
export interface Taken extends Lease {
  stole: number | null
}

/** A reused pid must not hold a plan for ever: a lease this old is a dead tick's, whoever answers now. */
const CEILING_MS = 3 * 60 * 60 * 1000

/** One statement, compare-and-swap on the holder judged gone, so a lease refreshed meanwhile is left alone. */
const TAKE = `INSERT INTO leases (plan, pid, taken_at) VALUES (@plan, @pid, @at)
  ON CONFLICT (plan) DO UPDATE SET pid = @pid, taken_at = @at WHERE leases.pid = @gone
  RETURNING plan, pid, taken_at`

export function take(db: Db, plan: number, now: Date = new Date(), pid: number = process.pid): Taken | null {
  const prior = rows(db).find((l) => l.plan === plan)
  const stole = prior !== undefined && gone(prior, now) ? prior.pid : null
  const won = db.prepare(TAKE).get({ plan, pid, at: now.toISOString(), gone: stole ?? 0 }) as Lease | undefined
  return won === undefined ? null : { ...won, stole }
}

/** The tick that leased a job hands it to the process it forked to run it, so the lease lives and dies with that process. */
export function handOver(db: Db, plan: number, from: number, to: number = process.pid): Lease | null {
  return (db.prepare('UPDATE leases SET pid = ? WHERE plan = ? AND pid = ? RETURNING plan, pid, taken_at')
    .get(to, plan, from) as Lease | undefined) ?? null
}

/** Restamps a live holder's lease, so the ceiling counts from its last beat; a dead holder's is left for `take`. */
export function beat(db: Db, plan: number, now: Date = new Date()): void {
  const row = rows(db).find((l) => l.plan === plan)
  if (row === undefined || !alive(row.pid)) return
  db.prepare('UPDATE leases SET taken_at = ? WHERE plan = ? AND pid = ?').run(now.toISOString(), plan, row.pid)
}

/** The forking tick beats its lap's lease this often: a lap's synchronous checks block its own loop. */
export const BEAT = 60_000


export async function holding<T>(db: Db, plan: number, work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => { skipped(() => { beat(db, plan) }, plan, BEAT / 1000) }, BEAT)
  try {
    return await work()
  } finally {
    clearInterval(timer)
    drop(db, plan)
  }
}

/** Frees a plan only while this process still holds it: a lease handed on is the other process's to free. */
export function drop(db: Db, plan: number, pid: number = process.pid): void {
  if (db.prepare('DELETE FROM leases WHERE plan = ? AND pid = ?').run(plan, pid).changes > 0) untag(db, plan)
}

export function clear(db: Db, plan: number): void {
  if (db.prepare('DELETE FROM leases WHERE plan = ?').run(plan).changes > 0) untag(db, plan)
}

/** Only a holder that died leaves `leased` on a plan, the tag `unleased` re-queues on. */
function untag(db: Db, plan: number): void {
  db.prepare("UPDATE plans SET wait_reason = NULL WHERE id = ? AND wait_reason = 'leased'").run(plan)
}

/** The leases a live tick still stands behind; the rest hold nothing. */
export function held(db: Db, now: Date = new Date()): Lease[] {
  return rows(db).filter((l) => !gone(l, now))
}

export function holder(db: Db, plan: number, now: Date = new Date()): Lease | null {
  return held(db, now).find((l) => l.plan === plan) ?? null
}

export function gone(lease: Lease, now: Date): boolean {
  return !alive(lease.pid) || Date.parse(lease.taken_at) <= now.getTime() - CEILING_MS
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // EPERM is a process another user owns, which is a process still.
    if (code === 'EPERM') return true
    if (code === 'ESRCH') return false
    throw error
  }
}

function rows(db: Db): Lease[] {
  return db.prepare('SELECT plan, pid, taken_at FROM leases ORDER BY plan').all() as Lease[]
}
