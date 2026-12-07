import type { Db } from '../store/index.ts'
import { hhmm } from '../store/lanes.ts'
import { held as leased } from '../store/leases.ts'
import { allPlans, inWindow, pipeNamed, type PipeRow, type PlanRow } from '../store/plans.ts'
import type { Step } from '../templates/pr-path.ts'
import { free, holder, take } from './heavy.ts'
import type { Outcome } from './kind.ts'

/** The bench steps that run Medusa. */
export function fuzzes(plan: PlanRow, step: Step): boolean {
  return plan.template === 'bench' && (step.name === 'score' || step.name === 'null_check')
}

export function benchWait(db: Db, plan: PlanRow, step: Step, now: Date): 'bench_score_busy' | 'bench_night' | 'long_job' | null {
  if (plan.template === 'bench' && step.name === 'score' && scoring(db, plan)) return 'bench_score_busy'
  if (fuzzes(plan, step) && !night(db, now)) return 'bench_night'
  return fuzzes(plan, step) && holder() !== null ? 'long_job' : null
}

/** A fuzzing step runs inside the tick, so the tick's own pid holds the slot until it returns. */
export function slotted(db: Db, plan: PlanRow, step: Step, run: () => Outcome): Outcome {
  if (!fuzzes(plan, step)) return run()
  if (!take(`plan ${String(plan.id)}: bench ${step.name}`, process.pid, new Date(), undefined, db)) {
    return { outcome: 'pass', held: true, spans: ['heavy_slot'], note: `the heavy slot is taken: ${holder()?.label ?? ''}` }
  }
  try {
    return run()
  } finally {
    free(process.pid)
  }
}

/** Another open bench plan at this step is leased by a live tick: scores share the host, so one runs at a time. */
function scoring(db: Db, plan: PlanRow): boolean {
  const leases = new Set(leased(db).map((l) => l.plan))
  return allPlans(db).some((p) => p.id !== plan.id && p.template === 'bench' && p.step === plan.step
    && (p.state === 'queued' || p.state === 'running') && leases.has(p.id))
}

/** A closed lane opens to its fuzzing plans while the refuzz pipe is open, at the refuzz pipe's width: one fuzz on the host. */
export function fuzzLane(db: Db, pipe: PipeRow, when: string): PipeRow | null {
  const refuzz = pipeNamed(db, 'refuzz')
  return refuzz !== null && refuzz.enabled === 1 && inWindow(refuzz, when) ? { ...pipe, max_concurrent: refuzz.max_concurrent } : null
}

function night(db: Db, now: Date): boolean {
  const pipe = pipeNamed(db, 'refuzz')
  return pipe === null || inWindow(pipe, hhmm(db, now))
}
