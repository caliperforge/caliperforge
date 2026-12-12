import { carried } from '../rails/completion-audit/index.ts'
import { eventsOf, logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { LANE } from '../store/lanes.ts'
import { holder } from '../store/leases.ts'
import { lanePipe } from '../store/origins.ts'
import { partOf } from '../store/parts.ts'
import { builderRan, internal, pipeNamed, planById, type PlanRow } from '../store/plans.ts'
import { clear } from '../store/refusals.ts'
import { researchParts, toBuild, toResearch } from '../store/reroute.ts'
import { labelled, measured } from '../templates/asked.ts'
import { folderOf } from '../templates/folder.ts'
import { unasked } from '../templates/research.ts'
import { rig } from '../templates/rig.ts'
import { estimate, files, section, TEST, writable } from './brief.ts'
import { unhold } from './hold.ts'
import type { Outcome } from './kind.ts'
import { stray } from './rule.ts'
import { ahead, committed, diffOf, get, maybe, move, put } from './workspace.ts'

const OUTPUT = '**Output:**'
export const MEASURE = '**Measure:**'
export const UNBUILT = 'the measurer needs a build'
export const WHY = '## Why the measurer needs a build'

const reasoned = (ask: string): boolean => ask.split(`\n${WHY}\n`).slice(1).some((s) => (s.split('\n## ')[0] ?? '').trim() !== '')

// A part's own lines end at its first blank line; the parent's ask and comments follow, and may carry their own `**Measure:**`.
export const own = (body: string): boolean => (body.split('\n\n')[0] ?? '').includes(`\n${MEASURE}`)

function asked(text: string, id: number): boolean {
  const out = labelled(text, OUTPUT)
  return unasked(text).length === 0 && (out === undefined ? measured(text) : folderOf(out, id) !== null)
}

function unbuildable(root: string, id: number): boolean {
  const rows = carried(maybe(root, id, 'step-2.handback.md') ?? '')
  const cases = typeof rows === 'string' ? [] : [...rows.values()].filter((row) => /^D\d+$/.test(row.id))
  return cases.some((row) => row.status === 'cannot-be-done')
    && cases.every((row) => row.status === 'cannot-be-done' || (row.status === 'done' && (row.pointer ?? '').split(':')[0]?.trim() === '.gitignore'))
}

function audited(root: string, id: number): boolean {
  const refusal = maybe(root, id, 'refusal.md') ?? ''
  return refusal.startsWith('step 3 rails refused by pre_review\n') && (refusal.split('\n')[2] ?? '').startsWith('completion-audit: cannot-be-done: ')
}

export function unresearchable(db: Db, root: string, plan: PlanRow, ask = maybe(root, plan.id, 'ask.md') ?? ''): string | null {
  if ((plan.template !== 'pr_path' && plan.template !== 'research') || !internal(plan) || plan.target_id !== null) return 'it is not a pr_path or research job of ours'
  if (unbuildable(root, plan.id)) return null
  if (builderRan(db, plan.id) && !audited(root, plan.id) && diffOf(root, plan.id).trim() !== '') return 'its builder already changed files'
  const clone = rig(ask, plan)
  const unbuilt = clone === null ? UNBUILT : `${UNBUILT} in ${clone}`
  return reasoned(ask) && eventsOf(db, plan.id, 'return').some((e) => e.actor === 'tick' && e.message.endsWith(unbuilt)) ? 'the measurer sent it back for a build' : null
}

function researchable(db: Db, root: string, plan: PlanRow, text: string): boolean {
  return unresearchable(db, root, plan, text) === null && asked(text, plan.id)
}

export function moved(db: Db, root: string, id: number): void {
  db.transaction(() => {
    lanePipe(db, LANE.research.pipe)
    const pipe = pipeNamed(db, LANE.research.pipe)
    if (pipe === null) throw new Error(`no ${LANE.research.pipe} pipe`)
    toResearch(db, id, pipe.id, LANE.research.seat)
  })()
  committed(root, id)
  aside(root, id)
}

export function aside(root: string, id: number): void {
  for (const name of ['refusal.md', 'question.md', 'issue.md']) {
    if (maybe(root, id, name) !== null) move(root, id, name, name.replace('.md', '.prev.md'))
  }
}

function machine(db: Db, parent: PlanRow): PlanRow {
  lanePipe(db, LANE.machine.pipe)
  const pipe = pipeNamed(db, LANE.machine.pipe)
  if (pipe === null) throw new Error(`no ${LANE.machine.pipe} pipe`)
  return { ...parent, template: LANE.machine.template, pipe_id: pipe.id, lane: 'machine', seat: LANE.machine.seat }
}

export function built(db: Db, root: string, id: number, why: string): string {
  const source = planById(db, partOf(db, id)?.parent ?? id)
  const lane = db.transaction((): string => {
    const to = source.template === 'research' ? machine(db, source) : source
    const name = to.lane ?? 'machine'
    toBuild(db, id, to, name, to.seat ?? LANE.machine.seat)
    clear(db, id)
    logged(db, { plan: id, kind: 'return', actor: 'tick', outcome: 'pass', message: `research → ${name}: ${why}`, pointer: null, run: null })
    return name
  })()
  aside(root, id)
  return lane
}

/** A research plan moved from a built pr_path goes back to step 3, its brief carrying the measured answer. */
export function returned(db: Db, root: string, plan: PlanRow): Outcome | null {
  const prev = maybe(root, plan.id, 'issue.prev.md')
  const rows = carried(maybe(root, plan.id, 'step-2.handback.md') ?? '')
  const cannot = typeof rows !== 'string' && [...rows.values()].some((row) => /^D\d+$/.test(row.id) && row.status === 'cannot-be-done')
  if (prev === null || !cannot || !ahead(root, plan.id)) return null
  const lane = built(db, root, plan.id, 'the measured answer passed review')
  put(root, plan.id, 'issue.md', `${prev}\n## Answer from the measurer (${new Date().toISOString().slice(0, 10)})\n\n${get(root, plan.id, 'answer.md')}\n`)
  return { outcome: 'pass', spans: [], note: `measured answer: back to the ${lane} lane at step 3`, rewind: 3 }
}

export function misrouted(db: Db, root: string, now: Date): void {
  const stray = researchParts(db).filter((r) => !own(r.body) && !measured(maybe(root, r.plan, 'ask.md') ?? '') && holder(db, r.plan, now) === null)
  for (const row of stray) built(db, root, row.plan, `its own lines carry no ${MEASURE}`)
}

/** An unbuilt pr_path plan of ours goes to the research lane at step 0, its ask carrying the research lines. */
export function rerouted(db: Db, root: string, plan: PlanRow, answer: string): boolean {
  const text = `${maybe(root, plan.id, 'ask.md') ?? ''}\n## Answer from the director (${new Date().toISOString().slice(0, 10)})\n\n${answer.trim()}\n`
  if (!researchable(db, root, plan, text) || stray(root, plan, answer) !== null) return false
  put(root, plan.id, 'ask.md', text)
  moved(db, root, plan.id)
  unhold(db, root, plan.id, 'director', 0)
  return true
}

/** The same move for a plan whose own ask already carries the research lines; a plan on the research lane needs no Measure or Output line. */
function researched(db: Db, root: string, plan: PlanRow): boolean {
  const text = maybe(root, plan.id, 'ask.md') ?? ''
  const ok = plan.lane === 'research' ? unresearchable(db, root, plan, text) === null && unasked(text).length === 0 : researchable(db, root, plan, text)
  if (!ok) return false
  moved(db, root, plan.id)
  return true
}

function builds(brief: string): boolean {
  const copied = section(brief, '## Vendored').split('\n').flatMap((line) => /^- `([^`]+)`/.exec(line)?.[1] ?? [])
  const listed = files(brief)
  return listed.length > 0 && listed.every((f) => TEST.test(f.path) || copied.includes(f.path)) && writable(brief).some((f) => TEST.test(f.path))
}

export function byHand(db: Db, root: string, plan: PlanRow, runs: string, brief: string | null): Outcome | null {
  if (brief === null || estimate(brief) !== 0 || builds(brief)) return null
  if (researched(db, root, plan)) return { outcome: 'pass', spans: [], note: `${runs}: research ask: sent to the research lane`, rewind: 0 }
  return { outcome: 'needs_ceo', spans: ['hand-run'], note: `${runs}: hand-run brief: it estimates 0 lines, so a person runs it; held until hand-run briefs have their own route` }
}
