import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ratcheted } from '../checks/ratchet.ts'
import { fill, ROSTER } from '../cli/digests.ts'
import { record as inbox, ticketOf } from '../cli/inbox.ts'
import { authority } from '../rails/authority/index.ts'
import { checked } from '../rails/checks/index.ts'
import { parse } from '../rails/diff.ts'
import { answers } from '../rails/completion-audit/answers.ts'
import { audit, record, undone } from '../rails/completion-audit/index.ts'
import { identifiers } from '../rails/identifiers/index.ts'
import { record as recordRail, type Verdict } from '../rails/record.ts'
import { scan } from '../rails/secret-scan/index.ts'
import { retired, weakened } from '../rails/test-weakened/index.ts'
import { sources, tight } from '../rails/tight/index.ts'
import { logged } from '../store/events.ts'
import { filesOf, listed, record as recordFiles } from '../store/files.ts'
import type { Db } from '../store/index.ts'
import { digestOf } from '../store/approvals.ts'
import { ratchetRules } from '../store/lanes.ts'
import { busy } from '../store/now.ts'
import { internal, laneOff, type PlanRow } from '../store/plans.ts'
import { profile, type Profile } from '../store/profile.ts'
import { slotWait } from '../store/readings.ts'
import { rebuilt } from '../store/runs.ts'
import { builder } from '../templates/pr-path.ts'
import { based, checks, finish, gated, mode, network, npm, own, rewrote, slot, type Commands, type Failure, type Run } from './checks.ts'
import { ciChecks } from './ci.ts'
import { clocked } from './clocked.ts'
import { newest, ruled } from './cited.ts'
import { outsideLanguage, sushi } from './gates.ts'
import { forkOf } from './home.ts'
import type { Outcome } from './kind.ts'
import { unlock } from './lock.ts'
import { seat } from '../runner/rules.ts'
import { broken, renumbered, strays } from './fence.ts'
import { fenceFor, languageFor } from './route.ts'
import { stamped } from './stamped.ts'
import { unassembled } from './unassembled.ts'
import { files } from './brief.ts'
import { diffOf, doneIds, drop, get, handedBack as handbackOf, maybe, planDir, PR_BRANCH, put, srcDir } from './workspace.ts'
import type { Wire } from './push.ts'
import { repoOf } from './ready.ts'
import { waivers } from './waived.ts'

type Rails = Profile['rails']

interface Finish { entries: Record<string, string[]>; minutes: number | undefined }

/**
 * Step 3: the six rails the map's step list names, in its order, ending at the first refusal, and
 * then the checkout's own type check, style check and tests. No reviewer tokens. The fill comes
 * first so that `rest()` reads a diff carrying the digests, not the ones the builder left behind.
 * Our own repo's suite runs on GitHub CI when `checks.where` says so, and on this laptop otherwise.
 */
export function preReview(db: Db, root: string, plan: PlanRow, wire?: Wire): Outcome {
  const repo = repoOf(db, plan)
  const read = repo === null ? null : profile(root, repo)
  const on = read?.rails
  const commands = read?.commands ?? {}
  const finishes = { entries: read?.finish ?? {}, minutes: read?.finish_minutes }
  const refusal = on?.digests === true && forkOf(root, plan) === null ? unfilled(db, plan.id, srcDir(root, plan.id)) : null
  if (refusal !== null) return refusal
  const lost = unassembled(db, root, plan) ?? undeleted(srcDir(root, plan.id), maybe(root, plan.id, 'issue.md') ?? '')
  if (lost !== null) return lost
  const bare = unbuilt(root, plan.id)
  const handback = bare ? '' : handbackOf(root, plan.id)
  const diff = diffOf(root, plan.id), waived = waivers(root, plan.id, digestOf(diff))
  if (bare && filesOf(db, plan.id).length === 0) recordFiles(db, plan.id, parse(diff).map((f) => ({ path: f.path, is_new: false })))
  const unaudited = bare || waived.has('completion-audit') ? null : completed(db, root, plan, handback, diff)
  if (unaudited !== null) return unaudited
  for (const [rail, run] of rest(db, root, plan, handback, diff, on).filter(([rail]) => !waived.has(rail))) {
    const verdict = run()
    recordRail(db, join(root, 'rails', rail), plan.id, verdict, 0)
    if (verdict.outcome !== 'pass') return named(rail, verdict)
  }
  return on?.ratchet === true ? ratchetFirst(db, root, plan, diff, on, commands, finishes, waived.get('checks'), wire) : suite(db, root, plan, on, commands, finishes, waived.get('checks'), wire)
}

/** The kernel removes only the hand-back's `## Deleted` rows, so a `(deleted)` row the tree still holds was never named there. */
export function undeleted(src: string, brief: string): Outcome | null {
  const kept = files(brief).filter((f) => f.deleted === true && existsSync(join(src, f.path))).map((f) => f.path)
  return kept.length === 0 ? null : { outcome: 'refuse', spans: kept, note: `deleted: ${kept.join(', ')} marked (deleted) in the brief and still in the tree; name each under ## Deleted in the hand-back` }
}

/** An adopted branch no builder has handed back yet. */
export function unbuilt(root: string, plan: number): boolean {
  return maybe(root, plan, PR_BRANCH) !== null && maybe(root, plan, 'step-2.handback.md') === null
}

function completed(db: Db, root: string, plan: PlanRow, handback: string, diff: string): Outcome | null {
  const stop = undone(handback, judged(root, plan.id, diff, handback), get(root, plan.id, 'issue.md'))
  const held = stamped(db, root, plan, handback, stop)
  if (held !== null) return held
  const prev = maybe(root, plan.id, 'step-2.handback.prev.md') ?? ''
  const ids = [...(maybe(root, plan.id, 'findings.md') ?? '').matchAll(/^- (G\d+) /gm)].map((m) => m[1] ?? '')
  const first = audit(handback, [...doneIds(get(root, plan.id, 'issue.md')), ...ids], prev, diff, `${maybe(root, plan.id, 'ask.md') ?? ''}\n${get(root, plan.id, 'issue.md')}`, maybe(root, plan.id, 'rulings.md') ?? '')
  record(db, plan.id, first, 0)
  if (first.outcome !== 'pass') return unfinishedFirst(root, plan.id, named('completion-audit', first))
  const open = [...(maybe(root, plan.id, 'findings.open.md') ?? '').matchAll(/^- (F\d+) /gm)].map((m) => m[1] ?? '')
  if (open.length === 0) return null
  const owed = answers(handback, open)
  record(db, plan.id, owed, 0)
  return owed.outcome === 'pass' ? null : named('completion-audit', owed)
}

/**
 * `step-3.judged` holds the last lap's diff, rulings.md, handback and issue.md digests: the diff standing still under a new ruling is unmoved.
 * A newest ruling block with a `Diff stands.` line, or whose marker `Diff stands.` follows at once, is not a new ruling.
 */
function judged(root: string, plan: number, diff: string, handback: string): boolean {
  const rulings = maybe(root, plan, 'rulings.md')
  const now = [digestOf(diff), rulings === null ? '' : digestOf(rulings), digestOf(handback), digestOf(get(root, plan, 'issue.md'))]
  const last = maybe(root, plan, 'step-3.judged')?.split('\n')
  put(root, plan, 'step-3.judged', now.join('\n'))
  const block = newest(rulings ?? '')
  if (/^Diff stands\.$/m.test(block) || /^\*\*Ruling \([^)]*\):\*\*[ \t]*Diff stands\.(?:\s|$)/.test(block)) return false
  return last !== undefined && last[0] === now[0] && last[2] === now[2] && last[3] === now[3] && last[1] !== now[1]
}

/** Only findings on paths the diff touches are the job's: the rest is main's debt. A held step comes round again, so it warns once not held. */
function ratchetFirst(db: Db, root: string, plan: PlanRow, diff: string, on: Rails, commands: Commands, finishes: Finish, waiver: string | undefined, wire?: Wire): Outcome {
  const { mode: set, raises } = ratchetRules(db)
  const touched = new Set(parse(diff).map((f) => f.path))
  const found = ratcheted(srcDir(root, plan.id), raises).filter((f) => touched.has(f.path))
  const message = found.map((f) => f.message).join('; ')
  if (found.length > 0 && set === 'refuse') return { outcome: 'refuse', spans: found.map((f) => `ratchet:${f.path}`), note: 'ratchet: the job grew a file past its budget', message }
  const outcome = suite(db, root, plan, on, commands, finishes, waiver, wire)
  if (found.length > 0 && outcome.held !== true) logged(db, { plan: plan.id, kind: 'ratchet', actor: 'ratchet', outcome: 'pass', message: `would refuse: ${message}`, pointer: null, run: null })
  return outcome
}

function suite(db: Db, root: string, plan: PlanRow, on: Rails, commands: Commands, finishes: Finish, waiver: string | undefined, wire?: Wire): Outcome {
  if (waiver !== undefined) return { outcome: 'pass', spans: [], note: `pre-review: six rails pass; checks ${waiver}` }
  // a stranger's npm scripts never run on this host. A stranger's repo in a language with its own seat runs that
  // language's gates: its builder already ran them at step 2, and a red fork CI after the reviews costs more.
  const local = on?.checks !== undefined
  const outside = local ? null : outsideLanguage(languageFor(db, plan, srcDir(root, plan.id), false))
  const base = maybe(root, plan.id, 'base.sha')?.trim()
  const guide = local || outside !== null ? [] : sushi(srcDir(root, plan.id), base)
  const ci = on?.checks === 'ci' ? ciChecks(db, root, plan, wire) : null
  if (ci !== null && 'wait' in ci) return ci.wait
  if (ci !== null && 'failed' in ci) {
    recordRail(db, join(root, 'rails', 'checks'), plan.id, checked(ci.failed, rewrote(root, plan.id, diffOf(root, plan.id))), 0)
    if (ci.failed !== null) return broke(db, root, plan, ci.failed)
    return { outcome: 'pass', spans: [], note: `pre-review: six rails pass; checks ran on GitHub CI at ${ci.at}` }
  }
  const heard: string[] = []
  const ran = local ? mode(srcDir(root, plan.id)) : outside ?? (guide.length > 0 ? 'sushi' : 'none')
  if (local || outside !== null || guide.length > 0) {
    const files = narrow(db, plan, on?.checks === 'ci')
    const alone = maybe(root, plan.id, 'step-3.capped') !== null
    const holder = slot(db, root, plan.id, join(planDir(root, plan.id), 'step-3.slot'), alone, local && files.length === 0)
    if (holder !== null) return { outcome: 'pass', held: true, spans: ['checks'], note: `checks wait: plan ${String(holder.plan)} is running its tests` }
    try {
      const diff = diffOf(root, plan.id)
      const failed = clocked(db, plan.id, ran, () => (guide.length > 0 ? gated(srcDir(root, plan.id), guide, noted(db, plan.id), [], (line) => { heard.push(line) }) : checks(srcDir(root, plan.id), commands, noted(db, plan.id), outside === null ? files : [],
        outside === null ? null : { language: outside, files: filesOf(db, plan.id).map((f) => f.path), ...(base === undefined ? {} : { base }), ...ruled(root, plan.id), ...(internal(plan) && plan.target_id === null ? { ours: true as const } : {}) },
        parse(diff).map((f) => f.path), finishes.minutes, (line) => { heard.push(line) }, ci === null ? undefined : own(srcDir(root, plan.id), filesOf(db, plan.id).map((f) => f.path), parse(diff).map((f) => f.path)))) ?? finish(srcDir(root, plan.id), finishes.entries, noted(db, plan.id), finishes.minutes))
      if (failed?.fault !== undefined) return faulted(db, root, plan, failed.fault)
      if (failed?.capped === true) { put(root, plan.id, 'step-3.capped', ''); return capped(failed, alone) }
      drop(root, plan.id, 'step-3.capped')
      const unjudged = failed === null ? null : offline(failed) ?? based(failed)
      if (unjudged !== null) return unjudged
      recordRail(db, join(root, 'rails', 'checks'), plan.id, checked(failed, rewrote(root, plan.id, diffOf(root, plan.id), diff), heard), 0)
      if (failed !== null) return broke(db, root, plan, failed)
    } finally {
      unlock(root, plan.id)
    }
  }
  return { outcome: 'pass', spans: [], note: `pre-review: six rails pass; checks ran ${ran}${heard.map((line) => `; ${line}`).join('')}` }
}

/** A Mac that cannot run tests holds the job with its retries and switches its lane off, with one inbox line. */
export function faulted(db: Db, root: string, plan: PlanRow, fault: string): Outcome {
  const name = laneOff(db, plan.pipe_id)
  const note = `Xcode on this Mac cannot run tests (${fault}): restart the Mac, or run xcodebuild -runFirstLaunch after an Xcode update, then cf pipe on ${name ?? 'its lane, already off'}`
  if (name !== null) inbox(root, [{ at: new Date().toISOString(), plan: plan.id, ticket: ticketOf(db, plan.id), kind: 'blocked', step: 3, name: 'rails', note }])
  return { outcome: 'pass', held: true, spans: ['xcode'], note }
}

/** A run the cap killed before any test went red is the gate's blip: it stays on step 3 until `BLIPS` in a row. */
export function capped(failed: Failure, alone = false): Outcome {
  const left = failed.unfinished ?? []
  return { outcome: 'refuse', blip: true, spans: ['checks:cap'], note: `${failed.command} timed out${alone ? ' alone' : ''}: killed at the cap with no test red${left.length === 0 ? '' : `; unfinished: ${left.join(', ')}`}`, message: failed.output }
}

/** A check that names no red test but a failed network line is the host's blip, as `capped()` is. */
export function offline(failed: Failure): Outcome | null {
  const line = failed.tests.length === 0 ? network(failed.output) : null
  return line === null ? null : { outcome: 'refuse', blip: true, spans: ['checks:network'], note: `${failed.command} exit ${failed.code}: the host's network failed: ${line}`, message: failed.output }
}

/**
 * A repo on GitHub CI narrows on every pass: GitHub runs its whole suite. Elsewhere the first build's lap
 * runs the whole suite, so every job is judged against it once, on the tree it built on. A rebuild only
 * touched the plan's own files, so its lap runs the tests those files reach and the suite is not paid for again.
 * A plan with no recorded file list gets the whole suite, which is the safe way to know nothing.
 */
export function narrow(db: Db, plan: PlanRow, ci = false): string[] {
  return ci || rebuilt(db, plan.id) ? filesOf(db, plan.id).map((f) => f.path) : []
}

const noted = (db: Db, plan: number): Run => (args, cwd, bin, cap) => npm(args, cwd, bin, cap, (doing, detail) => { busy(db, plan, doing, detail) }, undefined, slotWait(db, 'heavy_slot', `plan ${String(plan)}`), db)

/** The roster and seat files a fill reads are the builder's, so their typo refuses this plan where a throw takes the lap. */
function unfilled(db: Db, plan: number, src: string): Outcome | null {
  try {
    if (existsSync(join(src, 'cli/cf.ts'))) execFileSync('node', ['cli/cf.ts', 'digests'], { cwd: src, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    else fill(src, new Date().toISOString().slice(0, 10))
    return null
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logged(db, { plan, kind: 'digests', actor: 'pre_review', outcome: 'refuse', message, pointer: null, run: null })
    return { outcome: 'refuse', spans: [ROSTER], note: 'digests: the checkout could not be filled', message }
  }
}

function broke(db: Db, root: string, plan: PlanRow, failed: Failure): Outcome {
  const added = broken(srcDir(root, plan.id), failed.tests, filesOf(db, plan.id).map((f) => f.path),
    parse(diffOf(root, plan.id)).map((f) => f.path))
  for (const path of added ?? []) listed(db, plan.id, path)
  return {
    outcome: 'refuse',
    spans: [`checks:${failed.script}`, ...failed.tests],
    note: `${failed.command} exit ${failed.code}${failed.retried ? ' after one retry' : ''}${added === null ? '' : `; added to this job's files: ${added.join(', ')}`}`,
    message: failed.output,
  }
}

/**
 * Step 3 judges no prose: pr.md is a person's or step 8's, out of the builder's reach, and step 8's prose check
 * flags it on the card.
 */
function strangers(db: Db, plan: PlanRow): boolean {
  if (plan.target_id === null) return false
  const repo = repoOf(db, plan)
  return repo !== null && !repo.startsWith('caliperforge/')
}

function rest(db: Db, root: string, plan: PlanRow, handback: string, diff: string, on: Rails): [string, () => Verdict][] {
  const src = srcDir(root, plan.id)
  const language = languageFor(db, plan, src)
  const name = builder(language)
  if (name === null) throw new Error(`no ${String(language)} build seat`)
  const fence = fenceFor(db, plan.id, seat(root, name).manifest.write_paths, maybe(root, plan.id, 'issue.md') ?? '')
  const ours = on?.fence === true
  const outside = ours
    ? strays(parse(diff).map((f) => f.path), filesOf(db, plan.id).map((f) => f.path), handback, get(root, plan.id, 'issue.md'))
    : []
  const weakenedRail: [string, () => Verdict] = ['test-weakened', () => weakened(diff, 'green', [maybe(root, plan.id, 'ask.md') ?? '', get(root, plan.id, 'issue.md'), maybe(root, plan.id, 'rulings.md') ?? '', maybe(root, plan.id, 'pr.md') ?? ''].join('\n'), retired(maybe(root, plan.id, 'removed-tests.md') ?? '', maybe(root, plan.id, 'rulings.md') ?? '', handback))]
  const scope: [string, () => Verdict][] = [
    ['secret-scan', () => scan(diff)],
    ['authority', () => authority(root, name, diff, ours, fence, outside, ours ? renumbered(src, diff) : [])],
  ]
  // A stranger's repo is judged by its own CI and maintainers, not our house style rails.
  if (strangers(db, plan)) return [...scope, weakenedRail]
  return [
    ...scope,
    ['tight', () => tight(root, { diff, sources: sources(src, diff), description: '', code: on?.tight_code === true })],
    weakenedRail,
    ['identifiers', () => identifiers(src, handback, diff)],
  ]
}

function unfinishedFirst(root: string, plan: number, outcome: Outcome): Outcome {
  const command = maybe(root, plan, 'step-2.unfinished.md')
  return command === null ? outcome : { ...outcome, note: `the builder's test run did not finish: ${command.replace(/\s+/g, ' ').trim()}; ${outcome.note}` }
}

/** A step-3 refusal of the hand-back's text alone. `preReview` stops at the first refusing rail, so the note names one rail. */
export function handedBack(refusal: string): boolean {
  const note = refusal.split('\n')[2] ?? ''
  return refusal.startsWith('step 3 rails refused by pre_review\n')
    && (note.startsWith('identifiers: ') || (note.startsWith('completion-audit: ') && !note.includes(' open from the last review refuse, ')))
}

function named(rail: string, verdict: Verdict): Outcome {
  return { outcome: verdict.outcome, spans: verdict.spans, note: `${rail}: ${verdict.message}` }
}
