import { learningsIn } from './desk.ts'
import type { Db } from './index.ts'
import { zone } from './lanes.ts'
import { refusedIn } from './refusals.ts'

/** What was learned, drifted, decided, landed and refused on the local day `plan`'s title ends in, or today. */
export function packetOf(db: Db, plan: number) {
  const minutes = zone(db)
  const { title } = db.prepare('SELECT title FROM plans WHERE id = ?').get(plan) as { title: string | null }
  const day = /\d{4}-\d{2}-\d{2}$/.exec(title ?? '')?.[0] ?? new Date(Date.now() + minutes * 60000).toISOString().slice(0, 10)
  return dayOf(db, day)
}

/** What was learned, merged, drifted, decided, landed and refused on the local date `day`. */
export function dayOf(db: Db, day: string) {
  const minutes = zone(db)
  const learned = db.prepare('SELECT items FROM desk_learnings WHERE date = ?').get(day) as { items: string } | undefined
  const merged = db.prepare(`SELECT s.repo || '#' || s.pr FROM signals s JOIN plans p ON p.id = s.plan
    WHERE s.kind = 'merge' AND p.origin IS NULL AND date(s.at, ?) = ? ORDER BY s.id`).pluck().all(`${String(minutes)} minutes`, day) as string[]
  return { day, learned: JSON.parse(learned?.items ?? '[]') as unknown[], merged, ...between(db, day, day) }
}

/** What was learned, drifted, decided, landed and refused on the local dates from `from` to `to`, the newest 60 decisions and refusals kept. */
export function spanOf(db: Db, from: string, to: string) {
  const { drift, decisions, landed, refusals } = between(db, from, to)
  const learnings = learningsIn(db, from, to).map(({ date, items }) => ({ date, items: items.map((item) =>
    Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 600) : v]))) }))
  return {
    from, to, learnings, drift,
    decisions: (decisions as { why: string }[]).slice(-60).map((d) => ({ ...d, why: d.why.slice(0, 400) })), decisions_total: decisions.length,
    landed,
    refusals: refusals.slice(-60).map((r) => ({ ...r, title: r.title?.slice(0, 400) ?? null })), refusals_total: refusals.length,
  }
}

function between(db: Db, from: string, to: string) {
  const minutes = zone(db)
  const shift = `${String(minutes)} minutes`
  const on = [shift, shift, from, to]
  return {
    drift: db.prepare(`SELECT number, title, datetime(opened_at, ?) AS at FROM tickets
      WHERE title GLOB 'Drift: *' AND date(opened_at, ?) BETWEEN ? AND ? ORDER BY opened_at, number`).all(...on),
    decisions: db.prepare(`SELECT e.plan, p.title, e.actor, e.kind, e.message AS why, datetime(e.at, ?) AS at FROM events e
      LEFT JOIN plans p ON p.id = e.plan WHERE e.actor IN ('director', 'coo_lite') AND date(e.at, ?) BETWEEN ? AND ? ORDER BY e.id`).all(...on),
    landed: landedIn(db, from, to),
    refusals: refusedIn(db, from, to, minutes),
  }
}

/** Each plan with an origin whose gates approval of its head falls on a local date from `from` to `to`. */
export function landedIn(db: Db, from: string, to: string): unknown[] {
  const shift = `${String(zone(db))} minutes`
  return db.prepare(`SELECT p.id AS plan, p.origin, a.subject_digest AS digest, p.title, datetime(a.approved_at, ?) AS at FROM plans p
    JOIN approvals a ON a.subject_kind = 'plan' AND a.subject_id = p.id AND a.who = 'gates'
    WHERE p.origin IS NOT NULL AND a.subject_digest = p.head_digest AND date(a.approved_at, ?) BETWEEN ? AND ? ORDER BY p.id`).all(shift, shift, from, to)
}
