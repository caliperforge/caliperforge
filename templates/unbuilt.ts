import type { Outcome } from '../sequencer/kind.ts'
import { built, UNBUILT } from '../sequencer/reroute.ts'
import { maybe, put } from '../sequencer/workspace.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import { rig } from './rig.ts'

export function unbuilt(db: Db, root: string, plan: PlanRow, ask: string, runs: string, why: string): Outcome {
  put(root, plan.id, 'ask.md', `${maybe(root, plan.id, 'ask.md') ?? ''}\n## Why the measurer needs a build\n\n${why}\n`)
  const lane = built(db, root, plan.id, `${UNBUILT}${rig(ask, plan)?.replace(/^/, ' in ') ?? ''}`)
  return { outcome: 'pass', spans: [], note: `${runs}: ${UNBUILT}: sent to the ${lane} lane`, rewind: 0 }
}
