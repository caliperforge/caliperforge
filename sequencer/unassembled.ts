import { newest, unland } from '../store/deliverables.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { partsOf } from '../store/parts.ts'
import { rewind, type PlanRow } from '../store/plans.ts'
import { landedSha } from './approve.ts'
import { assembling } from './home.ts'
import type { Outcome } from './kind.ts'
import { srcDir, tried } from './workspace.ts'

/**
 * An assembling parent whose `origin/asm/<id>`, fetched from our fork first, lacks a part's landed commit: each such part loses its landing
 * and goes back to step 3. Not HEAD, which the send squashes onto upstream's main.
 */
export function unassembled(db: Db, root: string, plan: PlanRow): Outcome | null {
  const branch = assembling(db, plan)
  if (branch === null) return null
  const src = srcDir(root, plan.id)
  const fetched = tried(src, ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]) !== null
  if (!fetched) logged(db, { plan: plan.id, kind: 'unassembled', actor: 'pre_review', outcome: 'pass', message: `fetching ${branch} from our fork failed: judging the checkout's own origin/${branch}`, pointer: null, run: null })
  tried(src, ['merge', '--ff-only', `origin/${branch}`])
  const lost = partsOf(db, plan.id).flatMap((p) => p.plan !== null && newest(db, p.plan)?.state === 'pushed'
    && tried(src, ['merge-base', '--is-ancestor', landedSha(db, p.plan), `origin/${branch}`]) === null ? [p.plan] : [])
  if (lost.length === 0) return null
  for (const id of lost) {
    unland(db, id)
    rewind(db, id, 3)
  }
  const ids = lost.map(String)
  return { outcome: 'needs_ceo', spans: ['base:unassembled', ...ids.map((id) => `plan ${id}`)],
    note: `${branch} lacks the landed commit of plan ${ids.join(', ')}; each goes back to step 3 and lands on ${branch}${fetched ? '' : `; the fetch failed, so this is the checkout's own origin/${branch}`}` }
}
