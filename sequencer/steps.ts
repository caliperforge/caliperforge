import { CHECK, find } from '../cli/find.ts'
import type { Read } from '../cli/gh.ts'
import { moved } from '../cli/house.ts'
import { add } from '../cli/plan.ts'
import { CARD, waits } from '../cli/queue.ts'
import { vouched } from '../precedents/openings.ts'
import { parse } from '../rails/diff.ts'
import { building, filesOf, recorded, sharing, strays as recordStrays } from '../store/files.ts'
import { eventsOf } from '../store/events.ts'
import { stands } from '../store/stands.ts'
import type { Db } from '../store/index.ts'
import { partsOf } from '../store/parts.ts'
import { holder, waitsFor } from '../store/slot.ts'
import { builderRan, held, internal, needsCeo, newestOfOrigin, originIssue, originRef, planById, waiting, type PlanRow, type Wait } from '../store/plans.ts'
import { setTargetState, targetRef } from '../store/targets.ts'
import { afters, completed } from '../store/tickets.ts'
import { ideas, log, reading, steps as account } from '../templates/account.ts'
import { nullChecked, scored, scratch, steps as bench } from '../templates/bench.ts'
import { capture, desk, facts, gather, pack, score, steps as comms } from '../templates/comms.ts'
import { at, last, steps, type Step } from '../templates/pr-path.ts'
import { question, record, steps as research } from '../templates/research.ts'
import { approved, approvedPlan, batch, ceoApproved } from './approve.ts'
import type { Outcome } from './kind.ts'
import { preReview } from './rails.ts'
import { readyGate, proven, repoOf, target, type Target } from './ready.ts'
import { returned } from './reroute.ts'
import { stood } from './stance.ts'
import { hardware } from './hardware.ts'
import { opened, push, reviewable, type Wire } from './push.ts'
import { polled } from './unpolled.ts'
import { diffOf, drop, maybe, put } from './workspace.ts'
import { homeOf } from './home.ts'
import { freshBase } from './merge.ts'
import { hold } from './hold.ts'
import { raised } from './parks.ts'
import { publish } from './site.ts'
import { landed } from './landed.ts'
import { unlanded } from './unlanded.ts'
import { benchWait } from './night.ts'
import { running } from './long-job.ts'

interface StepMap {
  steps: Step[]
  at(step: number, language?: string | null, seat?: string | null): Step
  last(step: number): boolean
}

function listed(name: string, list: Step[]): StepMap {
  return {
    steps: list,
    at: (step) => {
      const found = list.find((s) => s.step === step)
      if (found === undefined) throw new Error(`${name} has no step ${String(step)}`)
      return found
    },
    last: (step) => step === list.at(-1)?.step,
  }
}

const MAPS: Record<PlanRow['template'], StepMap> = {
  pr_path: { steps, at, last },
  /** templates/comms.ts, templates/research.ts, templates/bench.ts and templates/account.ts import back into this module through sequencer/seat.ts, so their steps may not exist yet when this one loads. */
  get comms() { return listed('comms', comms) },
  get research() { return listed('research', research) },
  get bench() { return listed('bench', bench) },
  get account() { return listed('account', account) },
}

export function mapOf(template: PlanRow['template']): StepMap {
  return MAPS[template]
}

/**
 * What the tick says when it passes a plan over, as a reason the store checks rather than a
 * string a caller formats. `WAITING` carries the words; a target that names itself gets them from `parked`.
 */
export function blocked(db: Db, plan: PlanRow): Wait | null {
  const step = mapOf(plan.template).at(plan.step)
  if (step.fires === 'ceo') return internal(plan) || approvedPlan(db, plan) ? null : 'ceo_batch'
  if (step.name === 'ruling') return internal(plan) || approved(db, plan) || up(db, plan) ? null : 'target_approval'
  if (step.name === 'ready') return unready(db, plan) ? 'ready_proof' : null
  if (target(db, plan)?.state === 'parked' && !rechecks(db, plan)) return 'target_parked'
  if (running(db, plan)) return 'long_job'
  return benchWait(db, plan, step) ?? (overlapping(db, plan) === null ? null : 'file_overlap')
}

/** An outside job the ready kernel can stop or hold fires: only a proven one waiting on a plan with no pull request open waits here. */
function unready(db: Db, plan: PlanRow): boolean {
  if (internal(plan)) return !proven(db, plan) || waitsFor(db, plan) !== null
  const on = proven(db, plan) ? waitsFor(db, plan) : null
  return on !== null && opened(db, on) === null
}

/** The pull request step 8 or `cf adopt` stamped is still open: the target was approved when it went up. */
function up(db: Db, plan: PlanRow): boolean {
  const url = opened(db, plan.id)
  return url !== null && /\/pull\/\d+$/.test(url) && polled(db)({ evidence: url })
}

/**
 * A job about to build waits while another job in the same repo has one of its files in flight.
 * Only a build that has not started waits: a job already building is never stopped by this.
 */
export function overlapping(db: Db, plan: PlanRow): { plan: number; path: string } | null {
  if (mapOf(plan.template).at(plan.step).name !== 'build' || builderRan(db, plan.id)) return null
  return sharing(db, plan.id)
}

export const WAITING: Record<Wait, string> = {
  ceo_batch: 'awaiting the sign-off batch',
  target_approval: 'awaiting cf approve target',
  ready_proof: 'awaiting the ready proof',
  target_parked: 'its target is parked',
  token_ceiling: 'it spent the token ceiling since a person last sent it round',
  leased: 'another live tick holds it',
  over_cap: 'its lane is open and full',
  lane_over_cap: 'the lane cap was spent on a lower lane',
  no_step_map: 'its template has no step map',
  file_overlap: 'another job is building one of its files',
  bench_score_busy: 'another bench job is scoring', bench_night: 'bench fuzzing runs at night',
  long_job: 'its long job is running',
}

/** The parked target by name, which the bare reason cannot carry. */
export function parked(db: Db, plan: PlanRow): string | null {
  const row = target(db, plan)
  return row?.state === 'parked' ? `${row.repo}#${String(row.issue_no)} is parked` : null
}

export function kernel(db: Db, root: string, plan: PlanRow, wire?: Wire, read?: Read): Outcome {
  const step = mapOf(plan.template).at(plan.step)
  if (step.name === 'rails') return freshBase(db, root, plan) ?? strayed(db, root, plan) ?? railed(db, root, plan, wire)
  if (step.name === 'measure') return measure(db, root, plan, read)
  if (step.name === 'checkout') return scratch(root, plan)
  if (step.name === 'ready') return readyGate(db, root, plan, wire)
  if (step.name === 'batch') return batch(db, root, plan, wire)
  if (step.name === 'push') return push(db, root, plan, wire)
  if (step.name === 'gather') return gather(db, root, plan)
  if (step.name === 'facts') return facts(root, plan)
  if (step.name === 'desk') return desk(db, root, plan)
  if (step.name === 'publish') return publish(db, root, plan, step)
  if (step.name === 'capture') return capture(db, root)
  if (step.name === 'pack') return pack(db, root, plan)
  if (step.name === 'score') return plan.template === 'bench' ? scored(db, root, plan) : score(db, root, plan, step)
  if (step.name === 'null_check') return nullChecked(db, root, plan)
  if (step.name === 'question' || step.name === 'record') return step.name === 'question' ? question(root, plan) : returned(db, root, plan) ?? record(db, root, plan, wire)
  if (step.name === 'read') return reading(db, root, plan)
  if (step.name === 'ideas') return ideas(db, root, plan)
  if (step.name === 'log') return log(db, root, plan)
  return { outcome: 'pass', spans: [], note: step.name }
}

function railed(db: Db, root: string, plan: PlanRow, wire?: Wire): Outcome {
  const judged = preReview(db, root, plan, wire)
  const repo = repoOf(db, plan)
  if (judged.outcome === 'pass' && judged.held !== true && judged.rewind === undefined && repo !== null && holder(db, plan) === null) reviewable(db, root, plan, repo, wire)
  return judged
}

/**
 * Jobs are held apart on the paths their briefs named, and a build that wrote outside that list
 * breaks the promise silently. So every path the build wrote outside it goes into `plan_files` as a stray -- which
 * `sharing()` in store/files.ts reads on the next pick, and the rails do not -- and one an older job is building holds
 * this job here, that job named, until it settles. A path nobody else holds goes on to the rails.
 */
function strayed(db: Db, root: string, plan: PlanRow): Outcome | null {
  const listed = filesOf(db, plan.id).map((f) => f.path)
  if (listed.length === 0) return null
  const wrote = parse(diffOf(root, plan.id)).map((f) => f.path)
  recordStrays(db, plan.id, wrote.filter((path) => !listed.includes(path)))
  const other = building(db, plan.id, wrote)
  if (other === null) return null
  return { outcome: 'pass', held: true, spans: [other.path], note: `wrote ${other.path}, which plan ${String(other.plan)} is building; waits for it` }
}

/** The plan `strayed` holds this one on, read back from the paths it recorded, since the hold itself is not stored. */
export function heldOn(db: Db, plan: PlanRow): number | null {
  if (mapOf(plan.template).at(plan.step).name !== 'rails') return null
  return building(db, plan.id, recorded(db, plan.id))?.plan ?? null
}

/** A ticket with an `After:` line is not briefed until the plan of each issue it names lands; one that never will is held for a person. */
function after(db: Db, root: string, plan: PlanRow, read?: Read): Outcome | null {
  const ref = originRef(plan)
  if (ref === null) return null
  for (const row of afters(db, ref.repo, ref.no)) {
    const planless = newestOfOrigin(db, `https://github.com/${ref.repo}/issues/${String(row.n)}`) === undefined
    if (row.open && read !== undefined && planless) add(db, root, `${ref.repo}#${String(row.n)}`, 'after', undefined, read)
    const gate = unmet(db, ref.repo, row)
    if (gate === null) continue
    if (gate.on !== null) hold(db, root, plan.id, gate.why, new Date(), gate.on)
    else {
      needsCeo(db, plan, gate.why)
      held(db, plan.id, 'coo', gate.why)
    }
    return { outcome: 'pass', held: true, spans: [gate.issue], note: gate.why }
  }
  return null
}

/** Why `After: #n` still holds, and the plan to wait on when one is open; null once #n has landed. */
function unmet(db: Db, repo: string, { n, closed_at }: { n: number; closed_at: string | null }): { on: number | null; issue: string; why: string } | null {
  const found = newestOfOrigin(db, `https://github.com/${repo}/issues/${String(n)}`)
  const pred = found === undefined ? undefined : { ...found, closed_at }
  if (pred?.state === 'done' && (landed(db, pred.id) || met(db, pred.id))) return null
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

export function measure(db: Db, root: string, plan: PlanRow, read?: Read): Outcome {
  const gated = after(db, root, plan, read)
  if (gated !== null) return gated
  if (internal(plan)) return { outcome: 'pass', spans: [], note: `${homeOf(plan)}#${String(originIssue(plan))} is ours; no account to measure` }
  const row = target(db, plan)
  if (row === null) return { outcome: 'refuse', spans: ['targets'], note: `plan ${String(plan.id)} has no target row` }
  const span = `targets/${row.repo}#${String(row.issue_no)}`
  const again = read !== undefined && rechecks(db, plan)
  if (row.state !== 'ready' && row.state !== 'queued' && !again) return { outcome: 'refuse', spans: [span], note: `target state ${row.state}` }
  const rule = waits(db, root, row.repo, row.issue_no, read)
  if (rule !== null) {
    waiting(db, [{ plan: plan.id, why: 'target_parked' }])
    const note = `target_parked: ${rule}`
    const quiet = eventsOf(db, plan.id, 'measure').at(-1)?.message === note ? { quiet: true as const } : {}
    return { outcome: 'refuse', held: true, spans: [span], note, ...quiet }
  }
  const pulse = `${row.repo}#${String(row.issue_no)} ${row.pulse}`
  if (read === undefined) return { outcome: 'pass', spans: [], note: pulse }
  const house = moved(root, row.repo, read)
  if (house !== null) return { outcome: 'refuse', spans: [`house/${row.repo}.md`], note: house }
  const park = checked(db, root, plan, row, read)
  if (park === null) {
    drop(root, plan.id, 'parks.txt')
    if (row.state === 'parked') setTargetState(db, plan.target_id, 'ready')
    return stood(db, root, plan, row, read, span, pulse)
  }
  setTargetState(db, plan.target_id, 'parked')
  raised(db, root, plan, park, span)
  const quiet = eventsOf(db, plan.id, 'measure').at(-1)?.message === park ? { quiet: true as const } : {}
  return { outcome: 'refuse', held: true, spans: [span], note: park, ...quiet }
}

/** A target `checked()` or `hardware()` parked: its newest step 0 note is one of the questions `find()` or `hardware()` parks on. */
function rechecks(db: Db, plan: PlanRow): boolean {
  const row = target(db, plan)
  return row?.state === 'parked' && !stands(db, plan.id, 'parked', row.repo) && /^(?:wanted|unclaimed|shape|hardware): /.test(eventsOf(db, plan.id, 'measure').at(-1)?.message ?? '')
}

function checked(db: Db, root: string, plan: PlanRow, row: Target, read: Read): string | null {
  const ask = maybe(root, plan.id, 'ask.md') ?? ''
  const found = find(row.repo, row.issue_no, ask.includes(CARD), ceoApproved(db, plan), vouched(db, row.repo), read)
  const gear = found.park === null ? hardware(row.repo, row.issue_no, read) : { park: null, lines: '' }
  const at = ask.lastIndexOf(`\n${CHECK}\n`)
  put(root, plan.id, 'ask.md', `${at === -1 ? ask : ask.slice(0, at)}\n${found.section}${gear.lines}`)
  return found.park ?? gear.park
}

/** The repository and issue a plan's checkout is made from, if it has one. */
export function targetOf(db: Db, plan: PlanRow): { repo: string; issue_no: number; part: string } | null {
  return targetRef(db, plan.target_id)
}
