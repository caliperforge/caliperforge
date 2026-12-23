import { newest, unland } from '../store/deliverables.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { partOf, partsOf, type Part } from '../store/parts.ts'
import { rewind, type PlanRow } from '../store/plans.ts'
import { landedSha } from './approve.ts'
import { sideOf } from './forked.ts'
import { assembling, assembly, onto } from './home.ts'
import type { Outcome } from './kind.ts'
import { MAIN, srcDir, tried } from './workspace.ts'

/**
 * An assembling parent whose `sideOf`, fetched from our fork first and fast-forwarded onto, lacks a part's landed commit: each such part loses its landing
 * and goes back to step 3. Not HEAD, which the send squashes onto upstream's main.
 */
export function unassembled(db: Db, root: string, plan: PlanRow): Outcome | null {
  if (assembling(db, plan) === null) return null
  const branch = sideOf(db, root, plan.id)
  const src = srcDir(root, plan.id)
  const fetched = tried(src, ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]) !== null
  if (!fetched) logged(db, { plan: plan.id, kind: 'unassembled', actor: 'pre_review', outcome: 'pass', message: `fetching ${branch} from our fork failed: judging the checkout's own origin/${branch}`, pointer: null, run: null })
  tried(src, ['merge', '--ff-only', `origin/${branch}`])
  return unlanded(db, src, `origin/${branch}`, branch, sided(db, src, plan.id, branch, partsOf(db, plan.id)), fetched ? '' : `; the fetch failed, so this is the checkout's own origin/${branch}`)
}

/** A part whose checkout's MAIN, the fork branch `onto` names that `fetchMain` wrote, lacks a sibling's landed commit; any other plan, `unassembled`. */
export function stranded(db: Db, root: string, plan: PlanRow): Outcome | null {
  const home = assembly(db, plan), part = partOf(db, plan.id)
  if (home === null || part === undefined) return unassembled(db, root, plan)
  const dir = srcDir(root, plan.id), branch = onto(db, root, plan)
  return unlanded(db, dir, MAIN, branch, sided(db, dir, home.parent, branch, partsOf(db, part.parent).filter((p) => p.plan !== plan.id)), '')
}

/** On a side branch, seeded at a pull request head that `squash` built over `base.sha`, the parts landed on `asm/<parent>` arrive by content, not ancestry: every part but those. */
function sided(db: Db, dir: string, parent: number, branch: string, parts: Part[]): Part[] {
  const asm = `asm/${String(parent)}`
  if (branch === asm) return parts
  if (tried(dir, ['fetch', '--no-tags', 'origin', `+refs/heads/${asm}:refs/remotes/origin/${asm}`]) === null)
    logged(db, { plan: parent, kind: 'unassembled', actor: 'pre_review', outcome: 'pass', message: `fetching ${asm} from our fork failed: judging the checkout's own origin/${asm}`, pointer: null, run: null })
  return parts.filter((p) => p.plan === null || newest(db, p.plan)?.state !== 'pushed'
    || tried(dir, ['merge-base', '--is-ancestor', landedSha(db, p.plan), `origin/${asm}`]) === null)
}

function unlanded(db: Db, dir: string, ref: string, branch: string, parts: Part[], after: string): Outcome | null {
  const lost = parts.flatMap((p) => p.plan !== null && newest(db, p.plan)?.state === 'pushed'
    && tried(dir, ['merge-base', '--is-ancestor', landedSha(db, p.plan), ref]) === null ? [p.plan] : [])
  if (lost.length === 0) return null
  for (const id of lost) {
    unland(db, id)
    rewind(db, id, 3)
  }
  const ids = lost.map(String)
  return { outcome: 'needs_ceo', spans: ['base:unassembled', ...ids.map((id) => `plan ${id}`)],
    note: `${branch} lacks the landed commit of plan ${ids.join(', ')}; each goes back to step 3 and lands on ${branch}${after}` }
}
