import { z } from 'zod'
import { record, ticketOf } from '../cli/inbox.ts'
import { alerter, type Post } from '../cli/watch.ts'
import type { Provider } from '../providers/kind.ts'
import { packet } from '../runner/index.ts'
import { load, seat, tight } from '../runner/rules.ts'
import { decision } from '../store/ask.ts'
import { appliedOf, decisions } from '../store/decisions.ts'
import { pushed } from '../store/deliverables.ts'
import { asked, setting } from '../store/drift.ts'
import { dropped, eventsOf, kindsOf, logged, lookedSince } from '../store/events.ts'
import { resumed, retried, returnToLane } from '../store/holds.ts'
import type { Db } from '../store/index.ts'
import { cap, hhmm, wall } from '../store/lanes.ts'
import { clear as unlease, take } from '../store/leases.ts'
import { busy, current, idle } from '../store/now.ts'
import { builderRan, end, held, inWindow, needsCeo, originRef, pipeOf, planById, PlanRow, retry } from '../store/plans.ts'
import { clear, sentOnce } from '../store/refusals.ts'
import { kin, runs, stopped, waitable, waking, type Stop } from '../store/stops.ts'
import { pending } from '../store/transcript.ts'
import { split, type Part } from './brief.ts'
import { thrice } from './covered.ts'
import { waive } from './design.ts'
import { hold, isHeld, restart, unhold } from './hold.ts'
import { found } from './findings.ts'
import { attempted, fixed, stop } from './fixed.ts'
import { released } from './fixer.ts'
import { barred, returned } from './park.ts'
import { prose } from './prose.ts'
import { builderWork, outOfReach, WAITING } from './reach.ts'
import { WIRE, type Wire } from './push.ts'
import { redundant } from './redundant.ts'
import { repeating, twice } from './refiling.ts'
import { accepted, edits, excusing, fenced, lacked, opened, overruled, owned, rule, stray } from './rule.ts'
import { recorded } from './seat.ts'
import { parted } from './split.ts'
import { mapOf } from './steps.ts'
import { ticketed } from './ticket.ts'
import { history, parentAsk } from './record.ts'
import { READ, SERVER, server } from './upstream.ts'
import { waiveWide } from './waived.ts'
import { widen } from './widen.ts'
import { afresh, cloned, drop, maybe, move, planDir, put, snapshot, srcDir } from './workspace.ts'

const FIELDS = ['applies to', 'instruction', 'files', 'resume at', 'verify'] as const
const field = z.string().trim().min(1).optional()
const MOVES = ['rule', 'waive', 'close', 'file', 'ask_ceo', 'ask_coo', 'return', 'fix', 'widen', 'park'] as const

const Said = z.object({
  move: z.enum(MOVES),
  why: z.string().trim().min(1),
  answer: z.string().trim().min(1).optional(),
  ticket: z.string().trim().min(1).transform((t) => t.slice(0, 140)).optional(),
  class: z.coerce.number().int().min(1).max(4).optional(),
  until: z.string().trim().min(1).refine((t) => !Number.isNaN(Date.parse(t))).optional(),
  'applies to': field, instruction: field, files: field, 'resume at': field, verify: field, overrules: field,
}).strict().refine((m) => m.move !== 'rule' || m.answer !== undefined, { path: ['answer'] })
  .refine((m) => m.move !== 'file' || m.ticket !== undefined, { path: ['ticket'] })
  .refine((m) => m.move !== 'ask_ceo' || m.class !== undefined, { path: ['class'] })
  .refine((m) => m.move !== 'park' || m.until !== undefined, { path: ['until'] })

const DESIGN = /^step 4 review refused by \S+\n\ndesign[: ]/
const WIDE = /^ {2}- brief\.wide$/m
const QUOTA = /^Greptile was asked .* is the COO's call$/

type Move = z.infer<typeof Said> | { move: 'split'; why: string; parts: Part[] }

interface Only { moves: Move['move'][]; why: string; choose: string }

const CAPPED: Only = { moves: ['rule', 'waive', 'split', 'park'], why: 'the plan stopped at its build cap', choose: '. Choose rule, waive, split or park.' }
const FULL: Only = { moves: ['widen', 'park', 'file'], why: 'the job waits on a full pipe', choose: ', it is not stopped. Choose widen, park or file.' }
const SWEPT: Only = { moves: ['return', 'park', 'file'], why: 'the plan has not moved', choose: '. Choose return, park or file.' }

interface Told { outcome: 'pass' | 'needs_coo'; message: string; note?: string; pointer?: string | null }

export function applying(db: Db): boolean {
  return setting(db, 'director.apply') === '1'
}

export async function cooLite(db: Db, root: string, plan: PlanRow, provider: Provider, now: Date, post: Post,
  wire: Wire = WIRE, tried?: string): Promise<string> {
  const left = unasked(db, root, plan, now, post)
  if (left !== null) return left
  if (plan.wait_reason === 'token_ceiling' && sentOnce(db, plan.id)) return told(db, root, plan, now, { outcome: 'needs_coo', message: `ask_ceo: ${twice(db, plan)}` }, post)
  if (applying(db)) { const repeat = thrice(db, plan, now) ?? repeating(db, root, plan, wire, now); if (repeat !== null) return told(db, root, plan, now, repeat, repeat.outcome === 'pass' ? undefined : post) }
  let { m, said } = await ask(db, root, plan, provider, tried)
  const n = failures(db, root, plan)
  const only = maybe(root, plan.id, 'sweep.md') !== null ? SWEPT : plan.state !== 'blocked_on_ceo' && plan.state !== 'halted' ? FULL : capStop(db, plan.id) ? CAPPED : null
  const bar = only === SWEPT ? null : barred(db, root, plan.id)
  const first = refused(m, said, n, root, plan.id, only, bar)
  if (first !== null) {
    ({ m, said } = await ask(db, root, plan, provider, tried, first.fence))
    const again = refused(m, said, n, root, plan.id, only, bar)
    if (again !== null) return (only?.moves.includes('rule') ?? true) && m?.move === 'fix' && builderRan(db, plan.id) && builderWork(root, plan.id, m.why) && applying(db) && attempted(db, plan.id, apply, db, root, plan, { move: 'rule', why: m.why, answer: m.why }, wire, now) === true
      ? told(db, root, plan, now, { outcome: 'pass', message: `rule: ${m.why}${planById(db, plan.id).step <= 2 ? " (out of the fixer's reach, so the builder takes it)" : ''}` })
      : only !== null ? told(db, root, plan, now, { outcome: 'needs_coo', message: again.message }, post)
        : handUp(db, root, plan, { outcome: 'needs_coo', message: again.message }, said, provider, now, post, wire)
  }
  if (m === null) return handUp(db, root, plan, { outcome: 'needs_coo', message: 'ask_ceo: no readable answer' }, said, provider, now, post, wire)
  const message = `${m.move}: ${m.why}`
  const unmoved = withheld(db, root, plan, now, message)
  if (unmoved !== null) return unmoved
  const done = m.move === 'fix' ? await fixed(db, root, plan, m.why, provider, now, post, wire)
    : m.move !== 'ask_ceo' && m.move !== 'ask_coo' && attempted(db, plan.id, apply, db, root, plan, m, wire, now)
  if (done !== false && !(done instanceof Error)) return told(db, root, plan, now, { outcome: 'pass', message, pointer: done === true ? null : done })
  if (m.move === 'fix' && tried === undefined) return cooLite(db, root, planById(db, plan.id), provider, now, post, wire, m.why)
  if (m.move === 'ask_coo') return handUp(db, root, plan, { outcome: 'needs_coo', message }, said, provider, now, post, wire, () => { held(db, plan.id, 'coo', m.why) })
  if (m.move === 'ask_ceo') {
    const coo = m.class === 4 && ['ask.md', 'issue.md'].some((f) => /\bCOO hand steps?\b/i.test(maybe(root, plan.id, f) ?? '')), ceo = decision(said)
    held(db, plan.id, coo ? 'coo' : 'ceo', m.why)
    return told(db, root, plan, now, { outcome: 'needs_coo', message: `${coo ? `ask_ceo held for coo: ${m.why}` : message}${'block' in ceo ? `\n\n${ceo.block}` : ''}` }, post)
  }
  const failed = (m.move === 'rule' && stray(root, plan, written(m)) === null ? lacked(root, plan, m) : null) ?? `${m.move} did not apply, ${done instanceof Error ? done.message : UNAPPLIED[m.move]}${m.move === 'rule' ? ` (${stray(root, plan, written(m)) ?? ''})` : ''}: ${m.why}`
  const stuck = (): void => { needsCeo(db, plan); held(db, plan.id, 'coo', failed.split('\n')[0] ?? failed) }
  if (m.move !== 'fix' && !(m.move === 'widen' && plan.wait_reason === 'lane_over_cap' && eventsOf(db, plan.id, 'director').at(-1)?.message.startsWith('widen did not apply, ') === true && lookedSince(db, plan.id, now.toISOString().slice(0, 10)))) return handUp(db, root, plan, { outcome: 'needs_coo', message: failed }, said, provider, now, post, wire, stuck)
  stuck()
  return m.move === 'fix' ? told(db, root, plan, now, { outcome: 'needs_coo', message: failed }, post) : failed
}

function unasked(db: Db, root: string, plan: PlanRow, now: Date, post: Post): string | null {
  if (plan.state !== 'blocked_on_ceo' && plan.state !== 'halted' && plan.wait_reason !== 'over_cap') {
    return WAITING.has(plan.wait_reason ?? '') ? told(db, root, plan, now, { outcome: 'pass', message: `left alone: plan is ${plan.state}, waiting on ${plan.wait_reason ?? ''}` })
      : told(db, root, plan, now, { outcome: 'needs_coo', message: `ask_ceo: plan is ${plan.state}, not stopped` }, post)
  }
  if (plan.state !== 'blocked_on_ceo' || plan.step !== 6 || !eventsOf(db, plan.id, 'ready').slice(-1).some((e) => e.outcome === 'escalate' && QUOTA.test(e.message))) return null
  returnToLane(db, plan.id, 'director')
  return told(db, root, plan, now, { outcome: 'pass', message: 'return: Greptile\'s quota is spent, so ready goes on without it' })
}

function withheld(db: Db, root: string, plan: PlanRow, now: Date, message: string): string | null {
  return applying(db) ? null : told(db, root, plan, now, { outcome: 'needs_coo', message, note: `proposes ${message}` })
}

function refused(m: Move | null, said: string, n: number, root: string, plan: number, only: Only | null,
  bar: string | null): { fence: string; message: string } | null {
  if (only !== null && m !== null && !only.moves.includes(m.move)) {
    return { fence: `${m.move} is refused: ${only.why}${only.choose}`, message: `${m.move}: refused by the fence, ${only.why}` }
  }
  if (m?.move === 'return' && bar !== null) {
    return { fence: `return is refused: ${bar}. Choose file, park or split.`, message: `return: refused by the fence, ${bar}` }
  }
  const lacks = m?.move !== 'rule' && m?.move !== 'waive' ? null
    : m.instruction === undefined ? 'instruction' : m['resume at'] === undefined ? 'resume at' : null
  if (m !== null && lacks !== null) {
    return { fence: `${m.move} is refused: no ${lacks}. Write instruction (one imperative sentence) and resume at (the step), or choose another move.`,
      message: `${m.move}: refused by the fence, no ${lacks}` }
  }
  if (m?.move === 'fix') return outOfReach(root, plan, m.why)
  if (m?.move === 'ask_coo' && n < 2) {
    return { fence: `ask_coo is refused: ${String(n)} failed fixes on this stop, two are needed. Choose another move.`,
      message: `ask_coo: refused by the fence, ${String(n)} failed fixes on this stop` }
  }
  const ceo = m?.move === 'ask_ceo' ? decision(said) : null
  if (ceo === null || !('refused' in ceo)) return null
  return { fence: `ask_ceo is refused: ${ceo.refused}. Write the decision block, or choose another move.`,
    message: `ask_ceo: refused by the fence, ${ceo.refused}` }
}

export async function byHand(db: Db, root: string, provider: Provider, now: Date, post: Post = alerter(),
  wire: Wire = WIRE): Promise<string> {
  return fire(db, root, provider, now, post, wire, stops(db, root, now, post))
}

function stops(db: Db, root: string, now: Date, post: Post): Stop[] {
  const fresh: Stop[] = []
  for (const s of stopped(db, now).filter((s) => s.answered !== 1 && !isHeld(root, s.id))) {
    if (s.today >= 2) told(db, root, planById(db, s.id), now, { outcome: 'needs_coo', message: 'ask_coo: director answered this plan twice today' }, post)
    else fresh.push(s)
  }
  return fresh
}

async function fire(db: Db, root: string, provider: Provider, now: Date, post: Post, wire: Wire,
  fresh: Stop[]): Promise<string> {
  const [oldest] = fresh
  if (oldest === undefined) return 'no stopped plan'
  const busied = free(db, now) ?? (take(db, oldest.id, now) === null ? `plan ${String(oldest.id)} is leased` : null)
  if (busied !== null) return busied
  try {
    busy(db, oldest.id, 'director', `${String(fresh.length)} stops waiting`, now)
    return await cooLite(db, root, planById(db, oldest.id), provider, now, post, wire)
  } finally {
    idle(db, oldest.id)
    unlease(db, oldest.id)
  }
}

function live(db: Db): string | null {
  return current(db).some((n) => n.doing === 'director' && !n.stale) ? 'a director run is live' : null
}

export function free(db: Db, now: Date): string | null {
  return live(db) ?? capped(db, now)
}

function capped(db: Db, now: Date): string | null {
  const ran = runs(db, now)
  return ran >= Number(setting(db, 'coo_lite.max_daily') ?? 12) ? `cap reached: ${String(ran)} director runs today` : null
}

export function spare(db: Db, now: Date): string | null {
  const ran = asked(db, now)
  return live(db) ?? (ran >= Number(setting(db, 'director.findings_daily') ?? 3) ? `cap reached: ${String(ran)} finding runs today` : null)
}

function failures(db: Db, root: string, plan: PlanRow): number {
  const at = stop(root, plan.id)
  return decisions(db, plan.id).filter((d) => d.verb === 'ask_coo' && d.evidence === at).length
}

async function ask(db: Db, root: string, plan: PlanRow, provider: Provider, tried?: string,
  fence?: string): Promise<{ m: Move | null; said: string }> {
  load(db, root)
  const { manifest, prompt, hash } = seat(root, 'director')
  const dir = planDir(root, plan.id)
  const built = packet(manifest, prompt, tight(root), text(db, root, plan, tried, fence), dir, pending(dir, 'director'))
  const fired = await provider.fire({
    ...built,
    tools: [...built.tools, READ],
    servers: { [SERVER]: server(db, plan.id, 'director') },
    wall: wall(db),
  })
  recorded(db, plan.id, plan.step, 'director', hash, provider.name, manifest, fired)
  return fired.ended === 'completed' ? { m: read(fired.text), said: fired.text } : { m: null, said: '' }
}

function text(db: Db, root: string, plan: PlanRow, tried?: string, fence?: string): string {
  const at = (name: string): string => maybe(root, plan.id, name) ?? 'none'
  return [
    `# Job\n\nplan ${String(plan.id)}, state ${plan.state}, step ${String(plan.step)}, lane ${plan.lane ?? '-'}, ${plan.origin ?? 'no ticket'}${plan.wait_reason === null ? '' : `, waiting on ${plan.wait_reason}`}`,
    `# Moves\n\n${[...MOVES, ...(plan.step === 1 ? ['split'] : [])].filter((m) => m !== 'widen' || plan.wait_reason !== 'lane_over_cap').join(', ')}${plan.wait_reason === 'lane_over_cap' ? '\n\nwaits on lane_over_cap: only lanes.dial or the band frees it' : ''}`,
    `# Stop\n\n${maybe(root, plan.id, 'refusal.md') ?? at('question.md')}`,
    ...(maybe(root, plan.id, 'sweep.md') === null ? [] : [`# Sweep\n\n${at('sweep.md')}`]),
    ...(capStop(db, plan.id) ? [at('director.md')] : []),
    `# Findings\n\n${found(db, root, plan.id)}`,
    `# Orchestrator\n\n${at('orchestrator.md')}`,
    `# Ask\n\n${at('ask.md')}`,
    `# Parent ticket\n\n${parentAsk(db, root, plan)}`,
    `# Record\n\n${history(db, plan)}`,
    `# Rulings on this plan\n\n${own(root, plan)}`,
    `# Rulings on sibling plans\n\n${siblings(db, root, plan)}`,
    ...(tried === undefined ? [] : [`# Fixer\n\nthe fixer did not make this fix: ${tried}`]),
    ...(fence === undefined ? [] : [`# Fence\n\n${fence}`]),
  ].join('\n\n')
}

function capStop(db: Db, plan: number): boolean {
  return kindsOf(db, plan).filter((e) => e.kind === 'build_cap' || e.kind === 'director').at(-1)?.kind === 'build_cap'
}

function circling(db: Db, plan: number): boolean {
  const last = kindsOf(db, plan).filter((e) => ['stuck', 'director', 'return', 'retry'].includes(e.kind)).at(-1)
  return last?.kind === 'stuck' && last.outcome === 'needs_coo'
}

function sections(text: string | null): string[] {
  return (text ?? '').split(/^(?=## )/m).filter((s) => /^## (?:Ruling|Answer)/.test(s)).map((s) => s.trim())
}

function own(root: string, plan: PlanRow): string {
  const rulings = maybe(root, plan.id, 'rulings.md')?.trim() ?? ''
  const found = [...(rulings === '' ? [] : [`rulings.md:\n${rulings}`]),
    ...sections(maybe(root, plan.id, 'issue.md')).map((s) => `issue.md:\n${s}`)]
  return found.length === 0 ? 'none' : found.join('\n\n').slice(0, 6000)
}

function siblings(db: Db, root: string, plan: PlanRow): string {
  const ref = originRef(plan)
  if (ref === null) return 'none'
  const found = kin(db, ref.repo, ref.no, plan.id).flatMap((id) => ['ask.md', 'issue.md'].flatMap((name) =>
    sections(maybe(root, id, name)).map((s) => `plan ${String(id)}, ${name}:\n${s}`)))
  return found.length === 0 ? 'none' : found.join('\n\n').slice(0, 6000)
}

/** `why` has no length cap: a long one is still an answer. */
export function read(text: string): Move | null {
  const parts = split(text)
  if (parts !== null) return { move: 'split', why: `${String(parts.length)} jobs, not one`, parts }
  const fence = /^---\n([\s\S]*?)\n---$/m.exec(text)?.[1]
  if (fence === undefined) return null
  const got = Said.safeParse(prose(fence, ['why', 'answer', 'ticket', ...FIELDS, 'overrules']))
  if (got.success) return got.data
  const lined = Said.safeParse(Object.fromEntries([...fence.matchAll(/^(move|why|answer|ticket|class|until|applies to|instruction|files|resume at|verify|overrules):[ \t]*(.+)$/gm)]
    .map((m) => [m[1], (m[2] ?? '').trim()])))
  return lined.success ? lined.data : null
}

const UNAPPLIED: Record<Exclude<Move['move'], 'ask_ceo' | 'ask_coo'>, string> = {
  rule: 'the answer names a path a ruling may not carry',
  waive: 'the plan is not blocked_on_ceo, or its ruling names another job\'s folder',
  split: 'the parts were not filed',
  close: 'no deliverable is pushed',
  file: 'the ticket was not filed',
  return: 'the plan did not go back to its lane',
  fix: 'the fixer did not make the fix',
  widen: 'the pipe is already 8 wide, or the job waits on lane_over_cap, which only lanes.dial or the band frees',
  park: 'the plan was not held',
}

function written(m: z.infer<typeof Said>): string {
  const lines = FIELDS.flatMap((k) => m[k] === undefined ? [] : [`${k}: ${m[k]}`]).join('\n')
  return [m.answer ?? '', lines].filter((s) => s !== '').join('\n\n')
}
const resumeAt = (plan: PlanRow, m: z.infer<typeof Said>): number | undefined => /^(?:step )?(\d+)$/.exec(m['resume at'] ?? '')?.slice(1).map(Number)[0]
  ?? mapOf(plan.template).steps.find((s) => s.name === m['resume at']?.trim())?.step

function waiving(db: Db, root: string, plan: PlanRow, m: z.infer<typeof Said>): boolean {
  if (plan.state !== 'blocked_on_ceo' || rule(db, root, plan, 'director', written(m)) === null) return false
  opened(db, root, plan.id)
  const refusal = maybe(root, plan.id, 'refusal.md') ?? ''
  if (DESIGN.test(refusal)) waive(root, plan.id, m.why)
  if (WIDE.test(refusal)) waiveWide(db, root, plan.id, 'director', m.why)
  const from = /^step (\d+) /.exec(refusal)?.[1]
  const src = srcDir(root, plan.id), tree = cloned(src) ? snapshot(src) : undefined
  if (from !== undefined && tree !== undefined && resumed(db, plan.id, Number(from), tree, 'director')) {
    move(root, plan.id, 'refusal.md', 'refusal.prev.md')
  } else afresh(root, plan.id, retried(db, plan.id, 'director'))
  return true
}

function parked(db: Db, root: string, plan: PlanRow, m: z.infer<typeof Said>, now: Date): boolean {
  const on = [...m.why.matchAll(/\bplan (\d+)\b/g)].map((n) => Number(n[1])).find((n) => waitable(db, n, plan.id))
  if (on !== undefined) hold(db, root, plan.id, m.why, now, on, null)
  else hold(db, root, plan.id, m.why, now, null, new Date(m.until ?? ''))
  return true
}

/** Each move is the call its `cf` command makes; false leaves the stop with a person. */
function apply(db: Db, root: string, plan: PlanRow, m: Move, wire: Wire, now: Date): boolean | string {
  switch (m.move) {
    case 'rule': {
      const to = lacked(root, plan, m) === null ? rule(db, root, plan, 'director', written(m)) : null
      if (to === null) return false
      opened(db, root, plan.id)
      const at = resumeAt(plan, m)
      if (to === 'ask.md') { clear(db, plan.id); unhold(db, root, plan.id, 'director', at !== undefined && at < plan.step ? at : undefined) } else afresh(root, plan.id, (owned(root, plan, m.answer ?? '') ? !edits(root, plan, m.answer ?? '') : accepted(root, plan, m.answer ?? '') || excusing(root, plan, m.answer ?? '', overruled(m))) ? returnToLane(db, plan.id, 'director') : db.transaction(() => { clear(db, plan.id); return retry(db, plan, at) })())
      return true
    }
    case 'waive':
      return waiving(db, root, plan, m)
    case 'split':
      if (parted(db, root, plan, m.parts, wire).split !== true) return false
      end(db, plan.id, 'done')
      return true
    case 'close':
      if (!pushed(db, plan.id)) return redundant(db, plan, m.why, wire)
      end(db, plan.id, 'done')
      return true
    case 'file':
      return ticketed(db, root, plan, m.ticket ?? m.why, `Filed by director on plan ${String(plan.id)}.\n\n${m.why}`, m.why, wire, now, resumeAt(plan, m))
    case 'return': if (isHeld(root, plan.id)) { unhold(db, root, plan.id, 'director'); return true }
      returned(root, plan.id)
      opened(db, root, plan.id)
      restart(root, plan.id, fenced(root, plan) ? retry(db, plan) : returnToLane(db, plan.id, 'director'))
      return true
    case 'widen':
      return widen(db, root, plan, m.why)
    case 'park':
      return parked(db, root, plan, m, now)
    case 'fix':
    case 'ask_ceo':
    case 'ask_coo': return false
  }
}

function told(db: Db, root: string, plan: PlanRow, now: Date, t: Told, post?: Post): string {
  logged(db, { plan: plan.id, kind: 'director', actor: 'director', outcome: t.outcome, message: t.message, pointer: t.pointer ?? null, run: null })
  const ticket = ticketOf(db, plan.id)
  const kind = t.outcome === 'pass' ? 'refused' : 'blocked'
  record(root, [{ at: now.toISOString(), plan: plan.id, ticket, kind, step: plan.step, name: 'director', note: t.note ?? t.message }])
  post?.(`CaliperForge · ${ticket} needs you`, `plan ${String(plan.id)}, step ${String(plan.step)}. director: ${t.message}`)
  return t.message
}

async function handUp(db: Db, root: string, plan: PlanRow, t: Told, said: string, provider: Provider, now: Date, post: Post, wire: Wire,
  stay = (): void => undefined): Promise<string> {
  const taken = applying(db) && await fixed(db, root, plan, `${t.message}\n\n${said}`, provider, now, post, wire)
  if (taken && appliedOf(db, plan.id).at(-1) !== 'escalated') return told(db, root, plan, now, { ...t, outcome: 'pass' })
  if (taken) held(db, plan.id, 'coo', t.message.split('\n')[0] ?? t.message)
  else stay()
  return told(db, root, plan, now, t, taken ? undefined : post)
}

export const WAKE = ['token_ceiling', 'ready_proof', 'target_parked', 'no_step_map', 'over_cap'] as const

type Woken = (typeof WAKE)[number] | 'blocked_on_ceo'

/** The lease keeps two overlapping ticks off one stop. */
export async function woke(db: Db, root: string, provider: Provider, now: Date, post: Post = alerter(), wire: Wire = WIRE): Promise<void> {
  released(db, root, now, post, wire.merged)
  const throttled = cap(db).cap === 0
  for (const plan of waking(db, WAKE, now)) {
    const head = headOf(root, plan)
    const again = plan.priority <= 1 && inWindow(pipeOf(db, plan.pipe_id), hhmm(db, now))
      && !lookedSince(db, plan.id, new Date(now.getTime() - 3600000).toISOString())
    const parked = isHeld(root, plan.id)
    if (parked && !(again && ownPark(db, root, plan.id))) continue
    if (circling(db, plan.id)) continue
    if (throttled && plan.wait_reason === 'lane_over_cap') continue
    if (maybe(root, plan.id, 'orchestrator.md')?.split('\n')[0] === head ? dropped(db, plan.id) || !again : !again && plan.wait_reason === 'over_cap') continue
    if (take(db, plan.id, now) === null) continue
    try {
      if (parked) drop(root, plan.id, 'parked.md')
      put(root, plan.id, 'orchestrator.md', `${head}\n\n${await cooLite(db, root, plan, provider, now, post, wire)}\n`)
    } finally {
      unlease(db, plan.id)
    }
  }
}

function headOf(root: string, plan: PlanRow): string {
  const reason = woken(plan)
  return `step ${String(plan.step)} ${reason === 'blocked_on_ceo' ? `blocked ${stop(root, plan.id)}` : reason}`
}

export const heldAt = (root: string, plan: number): string | undefined => /^# Held (\S+)/.exec(maybe(root, plan, 'parked.md') ?? '')?.[1]
function ownPark(db: Db, root: string, plan: number): boolean {
  const last = eventsOf(db, plan, 'director').at(-1)
  const held = heldAt(root, plan)
  // events.at is CURRENT_TIMESTAMP in whole seconds, so a look in the note's own second is after it.
  return last?.outcome === 'pass' && last.message.startsWith('park: ') && held !== undefined
    && lookedSince(db, plan, new Date(Date.parse(held) - 1000).toISOString())
}

function woken(plan: PlanRow): Woken {
  return (WAKE as readonly string[]).includes(plan.wait_reason ?? '') ? plan.wait_reason as Woken : 'blocked_on_ceo'
}
