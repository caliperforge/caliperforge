import type { Db } from '../store/index.ts'
import { partsOf } from '../store/parts.ts'
import { newestOfOrigin, originIssue, planById } from '../store/plans.ts'
import { completed } from '../store/tickets.ts'
import { landed } from './landed.ts'
import { unlanded } from './unlanded.ts'

/** Why `After: #n` still holds, and the plan to wait on when one is open; null once #n has landed. */
export function unmet(db: Db, repo: string, { n, closed_at }: { n: number; closed_at: string | null }): { on: number | null; issue: string; why: string } | null {
  const url = `https://github.com/${repo}/issues/${String(n)}`
  const found = newestOfOrigin(db, url)
  const pred = found === undefined ? undefined : { ...found, closed_at }
  if (pred?.state === 'done' && (landed(db, pred.id) || met(db, pred.id))) return null
  if (pred !== undefined && pred.state !== 'done' && completed(db, url)) return null
  const part = pred?.state === 'done' ? unlanded(db, pred.id) : null
  const on = part === null ? pred : { ...part, closed_at: pred?.closed_at ?? null }
  const issue = part === null ? `#${String(n)}` : `#${String(originIssue(part))}`
  const named = part === null ? issue : `${issue} (part of #${String(n)})`
  const pushing = on?.state === 'done' && partsOf(db, on.id).length === 0
  const open = on?.closed_at === null && (pushing || ['queued', 'running', 'blocked_on_ceo'].includes(on.state))
  const why = on === undefined ? `#${String(n)} has no plan`
    : open ? `waits for ${named}, plan ${String(on.id)}, to land`
    : on.state === 'done' && !pushing ? `#${String(n)} split, and no open part of it has a plan`
    : on.closed_at === null ? (part === null ? `#${String(n)}'s plan ${String(on.id)} ended ${on.state}` : `${named} ended ${on.state}`)
    : `#${String(n)} closed without plan ${String(on.id)} landing`
  return { on: open ? on.id : null, issue, why }
}

function met(db: Db, parent: number): boolean {
  const parts = partsOf(db, parent)
  return parts.length > 0 && parts.every((p) => landed(db, p.plan) || (p.plan !== null && planById(db, p.plan).state === 'done' && completed(db, p.url)))
}
