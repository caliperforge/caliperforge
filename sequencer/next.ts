import { fixes } from '../store/back-on.ts'
import type { Db } from '../store/index.ts'
import { held, type Lease } from '../store/leases.ts'
import { cap, hhmm, pipes } from '../store/lanes.ts'
import { PARKED } from '../store/parked.ts'
import { inWindow, live, planById, type PipeRow, type PlanRow, type Wait } from '../store/plans.ts'
import { overBudget } from '../store/refusals.ts'
import type { Step } from '../templates/pr-path.ts'
import { fuzzes, fuzzLane } from './night.ts'
import { polling } from './polling.ts'
import { blocked, heldOn, mapOf, overlapping } from './steps.ts'

export type Route = { fire: Step } | { wait: Wait; on: number | null }
  | { wait: 'token_ceiling'; on: null; over: { spent: number; ceiling: number } }

interface Offer {
  pipe: PipeRow
  plans: PlanRow[]
  busy: boolean
}

/** The templates a step map exists for. A lane whose map is unwritten is on with nothing to step. */
const MAPPED = new Set(['pr_path', 'comms', 'research', 'bench', 'account'])

const OFF = new Set<Wait>(PARKED)

export function route(db: Db, plan: PlanRow, now: Date, mine: Lease | null = null): Route {
  if (others(db, now, mine).some((l) => l.plan === plan.id)) return { wait: 'leased', on: null }
  if (!MAPPED.has(plan.template)) return { wait: 'no_step_map', on: null }
  const stop = blocked(db, plan, now)
  if (stop !== null) return { wait: stop, on: stop === 'file_overlap' ? (overlapping(db, plan)?.plan ?? null) : null }
  const on = plan.state === 'running' ? heldOn(db, plan) : null
  if (on !== null && planById(db, on).pipe_id === plan.pipe_id) return { wait: 'file_overlap', on }
  const lane = working(offered(db, now, mine), cap(db).cap).find((o) => o.pipe.id === plan.pipe_id)
  if (lane === undefined) return { wait: 'lane_over_cap', on: null }
  if (!lane.plans.some((p) => p.id === plan.id)) return { wait: 'over_cap', on: null }
  const step = mapOf(plan.template).at(plan.step)
  const spends = step.fires === 'brief' || step.fires === 'seat' || step.fires === 'review'
  const over = spends ? overBudget(db, plan.id) : null
  return over === null ? { fire: step } : { wait: 'token_ceiling', on: null, over }
}

function others(db: Db, now: Date, mine: Lease | null): Lease[] {
  return held(db, now).filter((l) => l.plan !== mine?.plan || l.pid !== mine.pid)
}

/** Every open lane and what it would step, asked once: one reading of the queues serves the whole tick. */
export function offered(db: Db, now: Date, mine: Lease | null = null): Offer[] {
  const leased = new Set(others(db, now, mine).map((l) => l.plan))
  return lanes(db, now).map(({ pipe, plans }) => ({
    pipe, plans: picks(db, pipe, now, mine, plans), busy: plans.some((p) => leased.has(p.id)),
  }))
}

/**
 * Every enabled lane in its window with its plans, a closed lane with its fuzzing bench plans while `fuzzLane` opens it,
 * and a lane settle switched off, in its window, at width 1 with the fixes the director filed for its stop.
 */
export function lanes(db: Db, now: Date): { pipe: PipeRow; plans: PlanRow[] }[] {
  const when = hhmm(db, now)
  return pipes(db).flatMap((pipe) => {
    if (pipe.enabled === 0) return inWindow(pipe, when) ? fixing(db, pipe) : []
    if (inWindow(pipe, when)) return [{ pipe, plans: live(db, pipe) }]
    const fuzz = fuzzLane(db, pipe, when)
    const plans = live(db, pipe).filter((p) => fuzzes(p, mapOf(p.template).at(p.step)))
    return fuzz === null || plans.length === 0 ? [] : [{ pipe: fuzz, plans }]
  })
}

function fixing(db: Db, pipe: PipeRow): { pipe: PipeRow; plans: PlanRow[] }[] {
  const fix = new Set(fixes(db, pipe.id))
  const plans = live(db, pipe).filter((p) => fix.has(p.id))
  return plans.length === 0 ? [] : [{ pipe: { ...pipe, max_concurrent: 1 }, plans }]
}

/**
 * The cap is spent on lanes that can use it. A lane with nothing to step takes no slot, so at
 * cap 1 an idle lane does not hold the only slot against a lane with a plan it could step; among
 * lanes that can step, the lower id wins, which is the order `lanes` returns. A lane with a
 * job in flight in another process holds its slot.
 */
export function working(offers: Offer[], wide: number): Offer[] {
  return offers.filter((o) => o.plans.length > 0 || o.busy).slice(0, wide)
}

/**
 * The plans this pipe steps this tick, in priority order. A queued plan that is
 * blocked holds no slot; a running one holds the slot it already took, and so does
 * one another tick has leased, which this tick offers to nobody; a running one that
 * waits on a person or the outside world, or is held at the rails on a plan in its own pipe, and is not leased gives its slot up, and one at the rails waiting only on its GitHub run is stepped first, to poll it, and holds no slot.
 */
export function picks(db: Db, pipe: PipeRow, now: Date = new Date(), mine: Lease | null = null,
  among: PlanRow[] = live(db, pipe)): PlanRow[] {
  const leases = new Set(others(db, now, mine).map((l) => l.plan))
  const mapped = among.filter((p) => MAPPED.has(p.template))
  const free = mapped.filter((p) => {
    const stop = blocked(db, p, now)
    const on = p.state === 'running' ? heldOn(db, p) : null
    return leases.has(p.id) || (!mapped.some((o) => o.id === on)
      && (stop === null || (p.state === 'running' && overlapping(db, p) === null && !OFF.has(stop))))
  })
  return polling(db, pipe, free, leases)
    .filter((p) => !leases.has(p.id) && (p.state !== 'running' || blocked(db, p, now) === null))
}
