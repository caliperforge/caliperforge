import { carried } from '../rails/completion-audit/index.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { LANE } from '../store/lanes.ts'
import { lanePipe } from '../store/origins.ts'
import { partOf } from '../store/parts.ts'
import { pipeNamed, planById, type PlanRow } from '../store/plans.ts'
import { clear } from '../store/refusals.ts'
import { toBuild } from '../store/reroute.ts'
import { estimate, files, section, TEST, writable } from './brief.ts'
import type { Outcome } from './kind.ts'
import { ahead, get, maybe, move, put } from './workspace.ts'

export const MEASURE = '**Measure:**'
export const UNBUILT = 'the measurer needs a build'
export const WHY = '## Why the measurer needs a build'

// A part's own lines end at its first blank line; the parent's ask and comments follow, and may carry their own `**Measure:**`.
export const own = (body: string): boolean => (body.split('\n\n')[0] ?? '').includes(`\n${MEASURE}`)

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

function builds(brief: string): boolean {
  const copied = section(brief, '## Vendored').split('\n').flatMap((line) => /^- `([^`]+)`/.exec(line)?.[1] ?? [])
  const listed = files(brief)
  return listed.length > 0 && listed.every((f) => TEST.test(f.path) || copied.includes(f.path)) && writable(brief).some((f) => TEST.test(f.path))
}

export function byHand(runs: string, brief: string | null): Outcome | null {
  if (brief === null || estimate(brief) !== 0 || builds(brief)) return null
  return { outcome: 'needs_ceo', spans: ['hand-run'], note: `${runs}: hand-run brief: it estimates 0 lines, so a person runs it; held until hand-run briefs have their own route` }
}
