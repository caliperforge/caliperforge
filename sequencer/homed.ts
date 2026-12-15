import { homes } from '../store/homes.ts'
import type { PlanRow } from '../store/plans.ts'
import { maybe } from './workspace.ts'

/** The first home of the plan's lane that the first `**What:**` line of its ask names as a whole slug not right after `from`, or null when there is none or it is `home`. */
export function homed(root: string, plan: PlanRow, home: string): string | null {
  const named = /^\*\*What:\*\* (.*)$/m.exec(maybe(root, plan.id, 'ask.md') ?? '')?.[1]?.split(/[\s,]+/) ?? []
  const lane = plan.lane
  if (lane === null || lane === 'research') return null
  const first = named.find((word, at) => homes(lane).includes(word) && named[at - 1]?.toLowerCase() !== 'from')
  return first === undefined || first === home ? null : first
}
