import { z } from 'zod'
import type { Read } from '../cli/gh.ts'
import { firstLine } from '../sequencer/unpolled.ts'
import { logged } from './events.ts'
import type { Db } from './index.ts'
import { LANE, LANES, laneOf, priorityOf } from './lanes.ts'

export const HISTORY = 5000

const PART = /^(\d+)[a-z]\b/

const AFTER = /^After: (#\d+(?:, #\d+)*)\b/gm

const WAVE = /^wave:(\d+)$/

export const Listed = z.array(z.object({
  number: z.int(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  labels: z.array(z.object({ name: z.string() })),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  stateReason: z.string().nullable(),
}))

export type Listing = z.infer<typeof Listed>[number]

export const FIELDS = 'number,title,body,url,labels,createdAt,closedAt,stateReason'

export function partOf(title: string): number | null {
  const hit = PART.exec(title)?.[1]
  return hit === undefined ? null : Number(hit)
}

export function afterOf(body: string): number[] {
  return [...body.matchAll(AFTER)].flatMap((m) => (m[1] ?? '').split(', ').map((n) => Number(n.slice(1))))
}

export function afters(db: Db, repo: string, no: number, named: number[] = [], against = repo): { n: number; closed_at: string | null; open: boolean }[] {
  const own = db.prepare('SELECT after FROM tickets WHERE repo = ? AND number = ?').get(repo, no) as { after: string | null } | undefined
  const ns = [...new Set([...JSON.parse(own?.after ?? '[]') as number[], ...named])]
  const rows = db.prepare(`SELECT a.value AS n, c.closed_at, c.number IS NOT NULL AND c.closed_at IS NULL AS open
    FROM json_each(?) a LEFT JOIN tickets c ON c.repo = ? AND c.number = a.value ORDER BY a.key`)
    .all(JSON.stringify(ns), against) as { n: number; closed_at: string | null; open: number }[]
  return rows.map((r) => ({ ...r, open: r.open === 1 }))
}

export function completed(db: Db, url: string): boolean {
  return db.prepare(`SELECT 1 FROM tickets WHERE 'https://github.com/' || repo || '/issues/' || number = ?
    AND closed_at IS NOT NULL AND state_reason = 'COMPLETED'`).get(url) !== undefined
}

export function waveOf(labels: Listing['labels']): number | undefined {
  const hit = labels.map((l) => WAVE.exec(l.name)?.[1]).find((n) => n !== undefined)
  return hit === undefined ? undefined : Number(hit)
}

/** Only a `whole` listing, one shorter than the list limit, drops the rows of issues missing from it. */
export function recordListing(db: Db, repo: string, listed: Listing[], whole: boolean): void {
  const put = db.prepare(`INSERT INTO tickets (repo, number, title, lane, priority, after, parent, opened_at, closed_at, kind,
    state_reason, diagnosis_wrong, wave)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (repo, number) DO UPDATE SET title = excluded.title, lane = excluded.lane, priority = excluded.priority,
    after = excluded.after, parent = excluded.parent, opened_at = excluded.opened_at, closed_at = excluded.closed_at,
    kind = excluded.kind, state_reason = excluded.state_reason, diagnosis_wrong = excluded.diagnosis_wrong, wave = excluded.wave`)
  const drop = db.prepare('DELETE FROM tickets WHERE repo = ? AND number = ?')
  const kept: number[] = []
  for (const i of listed) {
    const lane = laneOf(i.labels)
    if (lane === null) {
      drop.run(repo, i.number)
      continue
    }
    const kind = i.labels.some((l) => l.name === 'fix') ? 'fix' : 'build'
    const wrong = i.labels.some((l) => l.name === 'diagnosis:wrong') ? 1 : 0
    const afters = afterOf(i.body)
    put.run(repo, i.number, i.title, lane, priority(db, repo, i), afters.length === 0 ? null : JSON.stringify(afters), partOf(i.title),
      i.createdAt, i.closedAt, kind,
      i.stateReason === '' ? null : i.stateReason, wrong, waveOf(i.labels) ?? null)
    kept.push(i.number)
  }
  if (whole) {
    db.prepare('DELETE FROM tickets WHERE repo = ? AND closed_at IS NULL AND number NOT IN (SELECT value FROM json_each(?))')
      .run(repo, JSON.stringify(kept))
  }
}

export interface Ticket {
  repo: string; number: number; title: string; lane: string; priority: number | null; after: string | null
  parent: number | null; opened_at: string | null; closed_at: string | null; kind: 'fix' | 'build' | null; wave: number | null
}

export function allTickets(db: Db): Ticket[] {
  return db.prepare('SELECT * FROM tickets ORDER BY repo, number').all() as Ticket[]
}

export function backfillTickets(db: Db, read: Read): number {
  const repos = [...new Set(LANES.map((l) => LANE[l].home))].map((repo) => {
    const list = (state: string): Listing[] => {
      const got = Listed.parse(read(['issue', 'list', '--repo', repo, '--state', state, '--limit', String(HISTORY), '--json', FIELDS]))
      if (got.length === HISTORY) throw new Error(`${repo} lists ${String(HISTORY)} ${state} issues, the limit; the history may be cut short`)
      return got
    }
    return { repo, listed: [...list('open'), ...list('closed')] }
  })
  for (const { repo, listed } of repos) recordListing(db, repo, listed, false)
  return repos.reduce((n, r) => n + r.listed.length, 0)
}

/** Two P labels make `add` refuse the issue; the ticket is still recorded, unpriced. */
function priority(db: Db, repo: string, i: Listing): number | null {
  try {
    return priorityOf(i.labels)
  } catch (error) {
    logged(db, { plan: null, kind: 'swallowed', actor: 'tickets', outcome: 'pass', message: `${repo}#${String(i.number)}: ${firstLine(error)}`, pointer: null, run: null })
    return null
  }
}
