import { homes } from '../store/homes.ts'
import type { PlanRow } from '../store/plans.ts'
import { maybe } from './workspace.ts'

/** A home of the plan's lane other than `home` that the first `**What:**` line of its ask names as a whole slug, or null. */
export function homed(root: string, plan: PlanRow, home: string): string | null {
  const named = /^\*\*What:\*\* (.*)$/m.exec(maybe(root, plan.id, 'ask.md') ?? '')?.[1]?.split(/[\s,]+/) ?? []
  return plan.lane === null ? null : homes(plan.lane).find((h) => h !== home && named.includes(h)) ?? null
}
