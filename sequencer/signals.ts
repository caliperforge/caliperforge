import type { Desk, Read } from '../cli/gh.ts'
import { all, notify, record as keep, type Event } from '../cli/inbox.ts'
import { fileComms } from '../store/comms.ts'
import { weeklyIn } from '../store/desk.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { hhmm, zone } from '../store/lanes.ts'
import { needsCeo, pipeNamed, planById, type PlanRow, rewind } from '../store/plans.ts'
import { clear } from '../store/refusals.ts'
import type { SignalRow } from '../store/signals.ts'
import { rowsAt } from './findings.ts'
import { assembling } from './home.ts'
import { WIRE, type Wire } from './push.ts'
import { fixed } from './split.ts'
import { threads } from './threads.ts'
import { unruled } from './unruled.ts'
import { shift } from './weekly.ts'
import { cloned, headSha, maybe, put, srcDir } from './workspace.ts'

interface Started {
  signal: number
  template: 'pr_path'
  plan: number
  step: number
}

/** A bot's score with no inline finding re-enters at the first review; the reviewers weigh it. */
const REVIEW_STEP = 4

/** A person's words re-enter at the brief: they grow the ask the brief is written from. */
const BRIEF_STEP = 1

/** Their red CI re-enters at the build: that is who can change the code. */
const BUILD_STEP = 2

/**
 * A person's review or comment goes back to the brief writer with the words added to the ask; a question among them comes back from its `unclear` fence, which
 * holds the plan for a person. A red check or an inline bot finding goes straight to the builder with the words in the refusal it reads, a bot score alone to the
 * reviewers. Either way the refusal count starts over, and the inbox says who asked. A changes-requested review on an assembled pull request becomes one fix part.
 */
export function started(db: Db, signal: SignalRow, root?: string, wire: Wire = WIRE): Started | null {
  if (signal.plan === null || signal.kind === 'merge') return null
  if (older(db, signal, signal.plan)) return null
  if (signal.kind === 'bot_review' && (signal.score ?? 5) >= 5) return null
  if (signal.kind === 'comment' && signal.author === 'ci') return null
  if (signal.kind === 'review' && signal.state === 'CHANGES_REQUESTED' && root !== undefined) {
    const parent = planById(db, signal.plan)
    if (assembling(db, parent) !== null) return fix(db, signal, parent, root, wire)
  }
  if (signal.kind === 'bot_review' && root !== undefined && ruledAt(root, signal)) {
    logged(db, { plan: signal.plan, kind: 'bot_review', actor: 'ruled', outcome: 'pass', message: `${signal.repo}#${String(signal.pr)}`, pointer: `signals:${String(signal.id)}`, run: null })
    return null
  }
  const found = signal.kind === 'bot_review' && root !== undefined ? rowsAt(root, signal.plan, signal.head) : []
  const step = signal.kind === 'bot_review' ? (found.length > 0 ? BUILD_STEP : REVIEW_STEP) : signal.kind === 'ci_red' ? BUILD_STEP : BRIEF_STEP
  rewind(db, signal.plan, step)
  if (step === BRIEF_STEP) reasked(db, signal, signal.plan, root, wire.merged)
  else asked(db, signal, signal.plan, root, step, found)
  return { signal: signal.id, template: 'pr_path', plan: signal.plan, step }
}

function ruledAt(root: string, signal: SignalRow): boolean {
  const { plan, head } = signal
  if (plan === null || head === null) return false
  const src = srcDir(root, plan)
  if (!cloned(src) || headSha(src) !== head) return false
  const { found, ruled } = unruled(root, plan, head, signal.body ?? '', /^G/)
  return found > 0 && ruled.length === found
}

/** The fix part lands on `asm/<parent>`, the pull request's head; a part that cannot be filed leaves the words waiting on the parent for a person. */
function fix(db: Db, signal: SignalRow, parent: PlanRow, root: string, wire: Wire): Started {
  try {
    return { signal: signal.id, template: 'pr_path', plan: fixed(db, root, parent, signal, wire), step: 0 }
  } catch (error) {
    logged(db, { plan: parent.id, kind: 'unfiled', actor: 'review', outcome: 'refuse',
      message: `fix part: ${error instanceof Error ? error.message : String(error)}`, pointer: null, run: null })
    rewind(db, parent.id, BUILD_STEP)
    asked(db, signal, parent.id, root, BUILD_STEP, [], false)
    return { signal: signal.id, template: 'pr_path', plan: parent.id, step: BUILD_STEP }
  }
}

function asked(db: Db, signal: SignalRow, plan: number, root: string | undefined, step: number, found: string[], direct = true): void {
  clear(db, plan)
  logged(db, { plan, kind: 'reopened', actor: signal.kind, outcome: 'pass', message: `${signal.repo}#${String(signal.pr)}`, pointer: null, run: null })
  if (!direct) needsCeo(db, planById(db, plan))
  if (root === undefined) return
  put(root, plan, 'refusal.md', `${words(signal)}${found.length === 0 ? '' : `\n${found.join('\n')}\n`}`)
  inbox(root, signal, plan, step, direct ? (step === BUILD_STEP ? 'build' : 'review') : 'waits for a person', found[0] ?? signal.body ?? '')
}

/** An adopted plan holds only `issue.md`, so its ask starts from that. */
function reasked(db: Db, signal: SignalRow, plan: number, root: string | undefined, read: Read): void {
  clear(db, plan)
  logged(db, { plan, kind: 'reopened', actor: signal.kind, outcome: 'pass', message: `${signal.repo}#${String(signal.pr)}`, pointer: null, run: null })
  if (root === undefined) return
  put(root, plan, 'ask.md', `${(maybe(root, plan, 'ask.md') ?? maybe(root, plan, 'issue.md') ?? '').trimEnd()}\n\n${words(signal)}${threads(db, signal, plan, read)}`)
  inbox(root, signal, plan, BRIEF_STEP, 'brief', signal.body ?? '')
}

function inbox(root: string, signal: SignalRow, plan: number, step: number, name: string, note: string): void {
  const event: Event = { at: signal.at, plan, ticket: `${signal.repo}#${String(signal.pr)}`, kind: 'asked', step,
    name, note: `${signal.author}: ${note.replace(/\s+/g, ' ').slice(0, 140)}` }
  keep(root, [event])
  notify([event])
}

export function words(signal: SignalRow): string {
  const said = signal.body ?? '(no words)'
  return `${signal.author} on ${signal.repo}#${String(signal.pr)} (${signal.kind}${signal.state === null ? '' : `, ${signal.state}`}, ${signal.at}):\n\n${said}\n\nspans:\n  - pr:${String(signal.pr)}\n`
}

const REQUESTED = /^\S+ on \S+#\d+ \(review, CHANGES_REQUESTED, [^)\n]*\):$/gm

const RULED = /^## (?:Ruling|Answer from the director)/

function lastRequest(text: string): number | undefined {
  return [...text.matchAll(REQUESTED)].at(-1)?.index
}

export function requested(added: string): boolean {
  return lastRequest(added) !== undefined
}

/** The ask less every ruling written above its last change request, which the maintainer's words overrule. */
export function overruled(ask: string): string {
  const at = lastRequest(ask)
  if (at === undefined) return ask
  return `${ask.slice(0, at).split(/^(?=## |\S+ on \S+#\d+ \()/m).filter((s) => !RULED.test(s)).join('')}${ask.slice(at)}`
}

/** A signal older than the plan is recorded, never replayed (ruling `signals.pre_adoption`). */
function older(db: Db, signal: SignalRow, plan: number): boolean {
  return Date.parse(signal.at) < Date.parse(planById(db, plan).queued_at)
}

/** The day's comms plan, filed once from 20:30 local on a comms lane someone left on. */
export function daily(db: Db, now: Date): void {
  if (hhmm(db, now) < '20:30') return
  if (!commsOn(db)) return
  const day = new Date(now.getTime() + zone(db) * 60000).toISOString().slice(0, 10)
  file(db, `daily ${day}`, null, now, 'daily clock', day)
}

/** The weekly post plan, filed once from local Thursday 07:00 on a comms lane someone left on. */
export function weekly(db: Db, now: Date): void {
  const local = new Date(now.getTime() + zone(db) * 60000)
  if (local.getUTCDay() !== 4 || hhmm(db, now) < '07:00' || !commsOn(db)) return
  const monday = shift(local.toISOString().slice(0, 10), -3)
  file(db, `weekly ${monday}`, null, now, 'weekly clock', monday)
}

/** From Friday 18:00 local, a Monday-to-Sunday week with no weekly post on the desk raises one card and one inbox event. */
export function late(db: Db, root: string, board: Desk, now: Date): void {
  const local = new Date(now.getTime() + zone(db) * 60000)
  const dow = local.getUTCDay()
  if (!(dow === 6 || dow === 0 || (dow === 5 && hhmm(db, now) >= '18:00'))) return
  const since = (dow + 6) % 7
  const day = (offset: number): string => new Date(local.getTime() + offset * 86400000).toISOString().slice(0, 10)
  const monday = day(-since)
  const ticket = `week ${monday}`
  if (weeklyIn(db, monday, day(6 - since)) || all(root).some((e) => e.kind === 'late' && e.ticket === ticket)) return
  const { url } = board.open('Weekly post not on the desk', `No weekly post is on the desk for the week of ${monday}.`)
  const event: Event = { at: now.toISOString(), plan: 0, ticket, kind: 'late', step: 0, name: 'weekly',
    note: `no weekly post on the desk: ${url}` }
  keep(root, [event])
  notify([event])
}

function commsOn(db: Db): boolean {
  return pipeNamed(db, 'comms')?.enabled === 1
}

export function file(db: Db, title: string, target: number | null, at: Date, actor: string, message: string): number | null {
  const plan = fileComms(db, title, target, at.toISOString())
  if (plan === null) return null
  logged(db, { plan, kind: 'filed', actor, outcome: 'pass', message, pointer: null, run: null })
  return plan
}
