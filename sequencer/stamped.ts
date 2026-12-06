import { record, type Verdict } from '../rails/completion-audit/index.ts'
import { digestOf } from '../store/approvals.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import { assembling } from './home.ts'
import type { Outcome } from './kind.ts'
import { maybe, move, put, srcDir, tried } from './workspace.ts'

/** A refused hand-back stops for the director, unless it is cannot-be-done and its `base.sha` or assembly head moved since its stamp: that one goes back to step 2. */
export function stamped(db: Db, root: string, plan: PlanRow, handback: string, stop: Verdict): Outcome | null {
  const tree = moved(db, root, plan, handback)
  if (stop.outcome === 'pass') return null
  if (tree === null || !stop.message.startsWith('cannot-be-done:')) {
    record(db, plan.id, stop, 0)
    return { outcome: 'needs_ceo', spans: stop.spans, note: `completion-audit: ${stop.message}` }
  }
  if (maybe(root, plan.id, 'refusal.md') !== null) move(root, plan.id, 'refusal.md', 'refusal.prev.md')
  return { outcome: 'pass', spans: ['step-2.handback.md'], rewind: 2, note: `completion-audit: ${stop.message} was handed back on ${tree}; back to step 2 for a fresh hand-back` }
}

/** `step-3.tree` holds the last lap's hand-back digest, `base.sha` and assembly head: the same hand-back on a moved tree names the tree it was written on. */
function moved(db: Db, root: string, plan: PlanRow, handback: string): string | null {
  const branch = assembling(db, plan)
  const head = branch === null ? '' : tried(srcDir(root, plan.id), ['rev-parse', `origin/${branch}`])?.trim() ?? ''
  const now = [digestOf(handback), maybe(root, plan.id, 'base.sha')?.trim() ?? '', head]
  const last = maybe(root, plan.id, 'step-3.tree')?.split('\n')
  put(root, plan.id, 'step-3.tree', now.join('\n'))
  const at = ([, base = '', sha = '']: string[]): string => `base ${base || 'none'}, head ${sha || 'none'}`
  return last !== undefined && last[0] === now[0] && (last[1] !== now[1] || last[2] !== now[2]) ? `${at(last)}, now ${at(now)}` : null
}
