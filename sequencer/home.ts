import type { Db } from '../store/index.ts'
import { partOf, partsOf } from '../store/parts.ts'
import { internal, originRef, planById, type PlanRow } from '../store/plans.ts'
import { targetRef } from '../store/targets.ts'
import { homed } from './homed.ts'
import { FORK, maybe, repoName, SELF } from './workspace.ts'

/**
 * The repo a plan of ours builds and lands in: the one its issue was filed on. A lane's home is
 * `store/lanes.ts` `LANE`; the kernel's own repo is `SELF`.
 */
export function homeOf(plan: PlanRow): string {
  return originRef(plan)?.repo ?? SELF
}

/** A plan on the kernel's own repo: the one tree with our npm scripts, roster digests and schema files. */
export function kernelPlan(plan: PlanRow): boolean {
  return internal(plan) && plan.target_id === null && homeOf(plan) === SELF
}

/** The branch on our fork a part of an outside plan is cut from and lands on, or null for any other plan. */
export function assembly(db: Db, plan: PlanRow): { branch: string; fork: string } | null {
  const part = partOf(db, plan.id)
  const target = targetRef(db, plan.target_id)
  return part === undefined || target === null ? null : internal(planById(db, part.parent)) ? assembly(db, planById(db, part.parent)) : { branch: `asm/${String(part.parent)}`, fork: `${FORK}/${repoName(target.repo)}` }
}

/** The branch an internal plan is cut from and lands on: the one its ask's `Base:` or `**Base:**` line names, else a part's nearest outside plan's `asm/<id>`, else `main`. */
export function onto(db: Db, root: string, plan: PlanRow): string {
  return /^(?:Base:|\*\*Base:\*\*) (?![0-9a-f]{7,40}(?: |$))([\w./-]+)(?: at [0-9a-f]{7,40})?$/m.exec(maybe(root, plan.id, 'ask.md') ?? '')?.[1] ?? assembly(db, plan)?.branch ?? 'main'
}

const FORKED = new RegExp(`^Fork: (${FORK}/[\\w.-]+)(?: from ([\\w.-]+/[\\w.-]+))?$`, 'm')

/** The repo of ours an internal ask's `Fork:` line has it cloned, built and landed in, else another home of its lane its first `**What:**` line names, or null. */
export const forkOf = (root: string, plan: PlanRow): string | null => FORKED.exec(maybe(root, plan.id, 'ask.md') ?? '')?.[1] ?? homed(root, plan, homeOf(plan))

/** The outside repo a `Fork: <ours> from <owner>/<name>` line has our fork made from when it does not exist yet, or null. */
export const upstreamOf = (root: string, plan: PlanRow): string | null => FORKED.exec(maybe(root, plan.id, 'ask.md') ?? '')?.[2] ?? null

/** The branch an outside plan split into parts is checked, reviewed and sent upstream from, or null for any other plan. */
export function assembling(db: Db, plan: PlanRow): string | null {
  if (internal(plan)) return null
  return partsOf(db, plan.id).length === 0 ? null : `asm/${String(plan.id)}`
}
