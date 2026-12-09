import { z } from 'zod'
import { decision } from './ask.ts'
import { logged } from './events.ts'
import type { Db } from './index.ts'
import { slot } from './parked.ts'

export const PipeRow = z.object({
  id: z.int(),
  name: z.string(),
  enabled: z.int(),
  window_start: z.string(),
  window_end: z.string(),
  max_concurrent: z.int(),
})

export type PipeRow = z.infer<typeof PipeRow>

/** Why the tick is not stepping a plan; the store refuses a reason outside the list on the way in. */
export const WAIT = ['ceo_batch', 'target_approval', 'ready_proof', 'target_parked', 'token_ceiling',
  'leased', 'over_cap', 'lane_over_cap', 'no_step_map', 'file_overlap', 'bench_score_busy', 'bench_night', 'long_job'] as const

export type Wait = typeof WAIT[number]

export const PlanRow = z.object({
  id: z.int(),
  pipe_id: z.int(),
  target_id: z.int().nullable(),
  template: z.enum(['pr_path', 'research', 'comms', 'bench', 'account']),
  state: z.enum(['queued', 'running', 'blocked_on_ceo', 'halted', 'done', 'refused']),
  queued_at: z.string(),
  step: z.int(),
  retries: z.int(),
  head_digest: z.string().nullable(),
  priority: z.int(),
  lane: z.enum(['machine', 'comms', 'research', 'uniswap', 'bench', 'site', 'loupe', 'rubin', 'bio', 'scrolls', 'fuzzrig', 'keychaindiff', 'paydesk']).nullable(),
  seat: z.string().nullable(),
  origin: z.string().nullable(),
  wait_reason: z.enum(WAIT).nullable(),
})

export type PlanRow = z.infer<typeof PlanRow>

const ISSUE = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/

/**
 * A plan filed from one of our own issues: it names an `origin` and no target row.
 * Our repo needs no pulse, no target approval and no signature to land.
 */
export function internal(plan: PlanRow): boolean {
  return plan.origin !== null
}

/** The repo and issue number an internal plan's origin url names. */
export function originRef(plan: Pick<PlanRow, 'origin'>): { repo: string; no: number } | null {
  const hit = plan.origin === null ? null : ISSUE.exec(plan.origin)
  return hit === null ? null : { repo: String(hit[1]), no: Number(hit[2]) }
}

/** The issue number an internal plan's origin url names. */
export function originIssue(plan: PlanRow): number | null {
  return originRef(plan)?.no ?? null
}

/** Wall-clock HH:MM in the zone the pipe windows are written in; the offset comes from the store. */
export function clock(now: Date, offsetMinutes = 0): string {
  const shifted = new Date(now.getTime() + offsetMinutes * 60000)
  return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function inWindow(pipe: PipeRow, hhmm: string): boolean {
  return pipe.window_start <= pipe.window_end
    ? hhmm >= pipe.window_start && hhmm <= pipe.window_end
    : hhmm >= pipe.window_start || hhmm <= pipe.window_end
}

export function openPipes(db: Db, hhmm: string): PipeRow[] {
  return db.prepare('SELECT * FROM pipes WHERE enabled = 1 ORDER BY id').all()
    .map((r) => PipeRow.parse(r))
    .filter((p) => inWindow(p, hhmm))
}

export function addPipe(db: Db, pipe: Omit<PipeRow, 'id'>): void {
  db.prepare(`INSERT INTO pipes (name, enabled, window_start, window_end, max_concurrent)
    VALUES (@name, @enabled, @window_start, @window_end, @max_concurrent)`).run(pipe)
}

export function addPlan(db: Db, row: Pick<PlanRow, 'pipe_id' | 'target_id' | 'template' | 'state' | 'queued_at' | 'lane' | 'seat' | 'origin' | 'step'>): number {
  return Number(db.prepare(`INSERT INTO plans (pipe_id, target_id, template, state, queued_at, lane, seat, origin, step)
    VALUES (@pipe_id, @target_id, @template, @state, @queued_at, @lane, @seat, @origin, @step)`).run(row).lastInsertRowid)
}

export function putPlan(db: Db, row: Pick<PlanRow, 'id' | 'pipe_id' | 'target_id' | 'template' | 'state' | 'queued_at' | 'step' | 'retries'>
  & Partial<Pick<PlanRow, 'lane' | 'seat' | 'origin'>>): void {
  db.prepare(`INSERT INTO plans (id, pipe_id, target_id, template, state, queued_at, step, retries, lane, seat, origin)
    VALUES (@id, @pipe_id, @target_id, @template, @state, @queued_at, @step, @retries, @lane, @seat, @origin)`)
    .run({ lane: null, seat: null, origin: null, ...row })
}

export function titles(db: Db, template: PlanRow['template']): (string | null)[] {
  return (db.prepare('SELECT title FROM plans WHERE template = ? ORDER BY id').all(template) as { title: string | null }[])
    .map((r) => r.title)
}

export function planTitle(db: Db, id: number): string | null {
  return db.prepare('SELECT title FROM plans WHERE id = ?').pluck().get(id) as string | null
}

export function plansOf(db: Db, template: PlanRow['template']): { id: number; title: string | null; state: PlanRow['state'] }[] {
  return db.prepare('SELECT id, title, state FROM plans WHERE template = ? ORDER BY id')
    .all(template) as { id: number; title: string | null; state: PlanRow['state'] }[]
}

export function pipeNamed(db: Db, name: string): PipeRow | null {
  const row = db.prepare('SELECT * FROM pipes WHERE name = ?').get(name)
  return row === undefined ? null : PipeRow.parse(row)
}

export function newestPlan(db: Db, target: number): number | null {
  return db.prepare('SELECT max(id) FROM plans WHERE target_id = ?').pluck().get(target) as number | null
}

export function openPlan(db: Db, target: number): number | null {
  const row = db.prepare("SELECT id FROM plans WHERE target_id = ? AND state IN ('queued', 'running')").get(target) as { id: number } | undefined
  return row?.id ?? null
}

export function queueTargetPlan(db: Db, pipe: number, target: number, priority: number): number {
  return Number(db.prepare(`INSERT INTO plans (pipe_id, target_id, template, state, queued_at, step, retries, priority)
    VALUES (?, ?, 'pr_path', 'queued', ?, 0, 0, ?)`)
    .run(pipe, target, new Date().toISOString(), priority).lastInsertRowid)
}

export function pipeOf(db: Db, id: number): PipeRow {
  return PipeRow.parse(db.prepare('SELECT * FROM pipes WHERE id = ?').get(id))
}

export function allPlans(db: Db): PlanRow[] {
  return db.prepare('SELECT * FROM plans ORDER BY id').all().map((r) => PlanRow.parse(r))
}

/** Every column, `held_*` and `waits_on` included, which `PlanRow` drops. */
export function planRows(db: Db): Record<string, unknown>[] {
  return db.prepare('SELECT * FROM plans ORDER BY id').all() as Record<string, unknown>[]
}

export function planById(db: Db, id: number): PlanRow {
  const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(id)
  if (row === undefined) throw new Error(`no plan ${String(id)}`)
  return PlanRow.parse(row)
}

export function newestOfOrigin(db: Db, origin: string): Pick<PlanRow, 'id' | 'state' | 'template'> | undefined {
  return db.prepare('SELECT id, state, template FROM plans WHERE origin = ? ORDER BY id DESC LIMIT 1').get(origin) as Pick<PlanRow, 'id' | 'state' | 'template'> | undefined
}

/** The pipe's name when this call switched it off; null when it was already off. */
export function laneOff(db: Db, pipe: number): string | null {
  const row = db.prepare('UPDATE pipes SET enabled = 0 WHERE id = ? AND enabled = 1 RETURNING name').get(pipe) as { name: string } | undefined
  return row?.name ?? null
}

export function dropPlan(db: Db, id: number): void {
  db.prepare('DELETE FROM plans WHERE id = ?').run(id)
}

export function dropPipes(db: Db, names: string[]): void {
  db.prepare(`DELETE FROM pipes WHERE name IN (${names.map(() => '?').join(', ')})`).run(...names)
}

export function relane(db: Db, plan: number, lane: PlanRow['lane']): void {
  db.prepare('UPDATE plans SET lane = ? WHERE id = ?').run(lane, plan)
}

/** Work already under way sorts first, so a released plan waits behind no later P0. */
export function live(db: Db, pipe: PipeRow): PlanRow[] {
  return db.prepare('SELECT p.* FROM queue_order q JOIN plans p ON p.id = q.plan WHERE q.pipe = ? ORDER BY q.position')
    .all(pipe.id).map((r) => PlanRow.parse(r))
}

/** A leased plan is mid-fire: it holds the slot it took whatever state the row is caught at. */
export function underCap(pipe: PipeRow, plans: PlanRow[], leased = new Set<number>()): PlanRow[] {
  const holds = (p: PlanRow): boolean => p.state === 'running' || leased.has(p.id)
  const out = plans.filter(holds)
  for (const plan of plans.filter((p) => !holds(p))) {
    if (out.length >= pipe.max_concurrent) break
    out.push(plan)
  }
  return out
}

export const BUILT = "seat NOT IN ('fixer', 'orchestrator', 'coo_lite', 'director')"

/** Whether a builder has ever run on this plan: a rewind onto step 1 finds the ticket it was built against, not a fresh one. */
export function builderRan(db: Db, plan: number): boolean {
  return db.prepare(`SELECT 1 FROM runs WHERE plan = ? AND step >= 2 AND ${BUILT}`).get(plan) !== undefined
}

/**
 * A plan the tick stepped carries no reason; one it passed over carries why, from the list the store checks.
 * `on` is the plan a `file_overlap` waits for; every other reason names none.
 */
export function waiting(db: Db, rows: { plan: number; why: Wait | null; on?: number | null }[]): void {
  const set = db.prepare(`UPDATE plans SET wait_reason = @why, waits_on = CASE WHEN state = 'blocked_on_ceo' THEN waits_on ELSE @on END,
    held_by = CASE WHEN state = 'blocked_on_ceo' THEN held_by WHEN ${ON_CEO} THEN 'ceo' WHEN held_by = 'ceo' THEN NULL ELSE held_by END,
    held_why = CASE WHEN state = 'blocked_on_ceo' THEN held_why WHEN ${ON_CEO} THEN @why WHEN held_by = 'ceo' THEN NULL ELSE held_why END
    WHERE id = @plan`)
  db.transaction(() => {
    for (const row of rows) set.run({ why: row.why, on: row.on ?? null, plan: row.plan })
  })()
}

const ON_CEO = "@why IN ('target_approval', 'ceo_batch')"

export const HOLDERS = ['ceo', 'coo'] as const

export type Holder = typeof HOLDERS[number]

export function holderOf(by: string): Holder {
  const hit = HOLDERS.find((h) => h === by)
  if (hit === undefined) throw new Error(`--by takes ${HOLDERS.join(' or ')}, not ${by}`)
  return hit
}

export function held(db: Db, plan: number, by: Holder, why: string): void {
  db.prepare('UPDATE plans SET held_by = ?, held_why = ? WHERE id = ?').run(by, why, plan)
}

const ENTER = `CASE WHEN state = 'running' OR (SELECT count(*) FROM plans o WHERE o.pipe_id = plans.pipe_id AND o.id <> plans.id
  AND ${slot('o.')}) < (SELECT max_concurrent FROM pipes WHERE pipes.id = plans.pipe_id) THEN 'running' ELSE 'queued' END`

export function advance(db: Db, plan: PlanRow, step: number): void {
  db.prepare(`UPDATE plans SET step = ?, state = ${ENTER} WHERE id = ?`).run(step, plan.id)
}

export function requeue(db: Db, plan: number, step: number): void {
  db.prepare("UPDATE plans SET step = ?, state = 'queued' WHERE id = ?").run(step, plan)
}

export function clearWaitsOn(db: Db, plan: number): void {
  db.prepare('UPDATE plans SET waits_on = NULL WHERE id = ?').run(plan)
}

export function holdOn(db: Db, plan: number, why: string, on: number | null, until: string | null = null): void {
  db.prepare(`UPDATE plans SET state = 'blocked_on_ceo', waits_on = @on, held_until = @until,
    held_why = CASE WHEN @on IS NULL THEN held_why ELSE @why END WHERE id = @plan`)
    .run({ on, until, why: why.split('\n')[0] ?? null, plan })
}

export function briefed(db: Db, plan: number, lines: Record<'title' | 'what' | 'why' | 'ends', string | null>): void {
  db.prepare('UPDATE plans SET title = ?, what = ?, why = ?, ends = ? WHERE id = ?')
    .run(lines.title, lines.what, lines.why, lines.ends, plan)
}

export function resume(db: Db, plan: number): void {
  db.prepare(`UPDATE plans SET state = ${ENTER} WHERE id = ? AND state = 'blocked_on_ceo'`).run(plan)
}

/** `stop` is `store/refusals.ts`'s call; `retries` only marks that the plan has been round once, which names a target's branch. */
export function back(db: Db, plan: PlanRow, step: number, stop: boolean, why: string): 'retried' | 'blocked_on_ceo' {
  if (stop) {
    needsCeo(db, plan, why)
    return 'blocked_on_ceo'
  }
  db.prepare(`UPDATE plans SET step = ?, retries = 1, state = ${ENTER} WHERE id = ?`)
    .run(Math.max(step, 0), plan.id)
  return 'retried'
}

/** A person sends a blocked plan round again: a refused build goes back to the builder, anything earlier re-runs its step. */
export function retry(db: Db, plan: PlanRow, to = plan.step): number {
  const step = Math.min(to, plan.template === 'comms' && plan.step === 3 ? 1 : Math.min(plan.step, 2))
  db.prepare(`UPDATE plans SET step = ?, state = ${ENTER} WHERE id = ?`).run(step, plan.id)
  return step
}

export function needsCeo(db: Db, plan: PlanRow, why: string | null = null): void {
  db.prepare("UPDATE plans SET state = 'blocked_on_ceo', held_by = 'coo', held_why = ? WHERE id = ?").run(why?.split('\n')[0] ?? null, plan.id)
  const ceo = decision(why ?? '')
  if (!('block' in ceo)) return
  logged(db, { plan: plan.id, kind: 'needs_ceo', actor: 'tick', outcome: 'escalate', message: ceo.block, pointer: null, run: null })
}

/** The plans whose checkout no step is coming back for. */
export function terminal(db: Db): number[] {
  return (db.prepare(`SELECT id FROM plans p WHERE state IN ('done', 'refused', 'halted') AND NOT EXISTS (SELECT 1 FROM parts JOIN plans q
    ON q.id = parts.parent WHERE parts.plan = p.id AND q.state NOT IN ('done', 'refused', 'halted'))`).all() as { id: number }[]).map((row) => row.id)
}

export function finish(db: Db, plan: PlanRow): void {
  db.prepare("UPDATE plans SET step = ?, state = 'done', wait_reason = NULL, waits_on = NULL WHERE id = ?").run(plan.step + 1, plan.id)
}

export function end(db: Db, plan: number, state: 'done' | 'refused'): void
export function end(db: Db, plan: number, state: 'halted', why: string): void
export function end(db: Db, plan: number, state: 'done' | 'refused' | 'halted', why?: string): void {
  db.prepare('UPDATE plans SET state = ?, wait_reason = NULL, waits_on = NULL WHERE id = ?').run(state, plan)
  if (why !== undefined) logged(db, { plan, kind: 'halted', actor: 'tick', outcome: 'refuse', message: why, pointer: null, run: null })
}

/** A signal on a pushed PR puts the plan back on the review step it escaped; the head it was signed at is no longer the head. */
export function rewind(db: Db, plan: number, step: number): void {
  db.prepare(`UPDATE plans SET step = ?, state = ${ENTER}, retries = 0, head_digest = NULL WHERE id = ?`)
    .run(step, plan)
}

/** The head the ready gate proved, which is the only head an approval row can be read against. */
export function stampHead(db: Db, plan: number, digest: string): void {
  db.prepare('UPDATE plans SET head_digest = ? WHERE id = ?').run(digest, plan)
}

export interface Overlap { plan: number; on: number; path: string | null }

/** The plans the last tick held on another job's files, and the job each waits for. */
export function overlapWaits(db: Db): Overlap[] {
  return db.prepare(`SELECT p.id AS plan, p.waits_on AS "on", (SELECT f.path FROM plan_files f
    JOIN plan_files mine ON mine.plan = p.id AND mine.path = f.path
    WHERE f.plan = p.waits_on AND f.path NOT LIKE '.cf/%' ORDER BY f.position LIMIT 1) AS path
    FROM plans p WHERE p.wait_reason = 'file_overlap' AND p.waits_on IS NOT NULL AND p.state IN ('queued', 'running')
    ORDER BY p.id`).all() as Overlap[]
}

interface Parked { id: number; step: number; state: string; repo: string | null; issue_no: number | null; held_why: string | null }

/** The blocked plans parked on another job, each named with the job it waits for. */
export function parked(db: Db): Parked[] {
  return db.prepare(`SELECT p.id, p.step, p.state, t.repo, t.issue_no,
    'until plan ' || w.id || ' lands (' || w.state || ', step ' || w.step || ')' AS held_why
    FROM plans p JOIN plans w ON w.id = p.waits_on LEFT JOIN targets t ON t.id = p.target_id
    WHERE p.state = 'blocked_on_ceo' ORDER BY p.queued_at, p.id`).all() as Parked[]
}
