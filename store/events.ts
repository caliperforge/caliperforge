import type { Fired, Provider } from '../providers/kind.ts'
import type { Db } from './index.ts'
import { loggedOnce } from './last.ts'
import { models, type Models } from './transcript.ts'

export interface Event {
  plan: number | null
  kind: string
  actor: string
  outcome: 'pass' | 'refuse' | 'needs_ceo' | 'escalate' | 'needs_coo' | 'start'
  message: string
  pointer: string | null
  run: number | null
}

export function logged(db: Db, e: Event, at: string | null = null, once?: string): number {
  if (once !== undefined) return loggedOnce(db, e, once)
  return db.transaction(() => Number(db.prepare(`INSERT INTO events (plan, kind, actor, outcome, message, pointer, run, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, coalesce(?, CURRENT_TIMESTAMP))`)
    .run(e.plan, e.kind, e.actor, e.outcome, e.message, e.pointer, e.run, at).lastInsertRowid))()
}

export function pointers(db: Db, kind: string): (string | null)[] {
  return db.prepare('SELECT pointer FROM events WHERE kind = ? ORDER BY id').pluck().all(kind) as (string | null)[]
}

export function eventsOf(db: Db, plan: number, kind: string): Pick<Event, 'actor' | 'outcome' | 'message'>[] {
  return db.prepare('SELECT actor, outcome, message FROM events WHERE plan = ? AND kind = ? ORDER BY id')
    .all(plan, kind) as Pick<Event, 'actor' | 'outcome' | 'message'>[]
}

export function ofKind(db: Db, ...kinds: string[]): Pick<Event, 'plan' | 'kind' | 'actor' | 'outcome' | 'message'>[] {
  return db.prepare('SELECT plan, kind, actor, outcome, message FROM events WHERE kind IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all(JSON.stringify(kinds)) as Pick<Event, 'plan' | 'kind' | 'actor' | 'outcome' | 'message'>[]
}

export function allEvents(db: Db): Pick<Event, 'plan' | 'kind' | 'actor' | 'outcome' | 'message'>[] {
  return db.prepare('SELECT plan, kind, actor, outcome, message FROM events ORDER BY id').all() as Pick<Event, 'plan' | 'kind' | 'actor' | 'outcome' | 'message'>[]
}

export function loggedSince(db: Db, kind: string, at: string): boolean {
  return db.prepare('SELECT 1 FROM events WHERE kind = ? AND julianday(at) >= julianday(?)').get(kind, at) !== undefined
}

/** The issue url the plan was refiled to, from its `refiled` event or the note a `cf gh refile` command step left. */
export function refiled(db: Db, plan: number): string | null {
  const message = db.prepare(`SELECT message FROM events WHERE plan = ? AND (kind = 'refiled' OR message LIKE 'cf gh refile %: https://%')
    ORDER BY id DESC LIMIT 1`).pluck().get(plan) as string | undefined
  return message?.split(' ').at(-1) ?? null
}

export function lookedSince(db: Db, plan: number, at: string): boolean {
  return db.prepare("SELECT 1 FROM events WHERE plan = ? AND kind = 'director' AND julianday(at) > julianday(?)").get(plan, at) !== undefined
}

export function dropped(db: Db, plan: number): boolean {
  const last = eventsOf(db, plan, 'director').at(-1)
  return last?.outcome === 'needs_coo' && /^\w+ did not apply, /.test(last.message)
}

export function lastSince(db: Db, kind: string, at: string): Pick<Event, 'outcome' | 'message'> | undefined {
  return db.prepare('SELECT outcome, message FROM events WHERE kind = ? AND julianday(at) > julianday(?) ORDER BY id DESC LIMIT 1')
    .get(kind, at) as Pick<Event, 'outcome' | 'message'> | undefined
}

export function heldOffline(db: Db, before: string): { plan: number; at: string }[] {
  return db.prepare(`SELECT plan, at FROM events e WHERE message LIKE ? AND julianday(at) < julianday(?)
    AND id = (SELECT max(id) FROM events n WHERE n.plan = e.plan) ORDER BY id`).all('%: the network is down; the next tick tries again', before) as { plan: number; at: string }[]
}

export function newestRun(db: Db): number {
  return (db.prepare('SELECT coalesce(max(id), 0) AS id FROM runs').get() as { id: number }).id
}

export function newestEvent(db: Db): number {
  return (db.prepare('SELECT coalesce(max(id), 0) AS id FROM events').get() as { id: number }).id
}

export function eventsAfter(db: Db, id: number): Event[] {
  return db.prepare('SELECT plan, kind, actor, outcome, message, pointer, run FROM events WHERE id > ? ORDER BY id').all(id) as Event[]
}

export function newestMode(db: Db): Run['mode'] | null {
  return (db.prepare('SELECT mode FROM runs ORDER BY id DESC LIMIT 1').get() as { mode: Run['mode'] | null }).mode
}

export function runSince(db: Db, plan: number, step: number, after: number): number | null {
  return (db.prepare('SELECT max(id) AS id FROM runs WHERE plan = ? AND step = ? AND id > ?')
    .get(plan, step, after) as { id: number | null }).id
}

/** The plan was stopped, or sent round by a person or the director, at or after its newest refusal; `at` is to the second. */
export function sentRound(db: Db, plan: number): boolean {
  return db.prepare(`SELECT 1 FROM events WHERE plan = ? AND kind IN ('retry', 'return', 'director', 'build_cap', 'needs_ceo')
    AND julianday(at) >= coalesce((SELECT max(julianday(at)) FROM refusals WHERE plan = ?), 0)`).get(plan, plan) !== undefined
}

export interface Run {
  plan: number
  step: number
  seat: string
  rule_hash: string
  provider: Provider['name']
  model: string
  effort: string
  exit: number
  fired: Pick<Fired, 'usage' | 'seconds' | 'transcript_path' | 'session'>
  mode?: 'build' | 'review' | 'fix' | 'log' | 'ship' | 'weekly' | 'catchup' | 'handback' | undefined
  staffed?: string | undefined
  phase?: string | undefined
}

// input_tokens already counts cache_write_tokens, so the uncached part is their difference.
const PRICED = `UPDATE runs SET cost_computed_usd = (
    SELECT ((runs.input_tokens - runs.cache_write_tokens) * p.input + (runs.cache_write_tokens - runs.cache_write_1h_tokens) * p.cache_write
      + runs.cache_write_1h_tokens * p.cache_write_1h + runs.cache_read_tokens * p.cache_read + runs.output_tokens * p.output) / 1e6
    FROM prices p WHERE p.provider = runs.provider AND p.model = runs.model AND julianday(p.effective_from) <= julianday(runs.at)
    ORDER BY julianday(p.effective_from) DESC LIMIT 1)
  WHERE cache_write_tokens IS NOT NULL`

export function runLogged(db: Db, r: Run): number {
  const row = db.prepare(`INSERT INTO runs (plan, step, seat, rule_hash, provider, model, effort,
    input_tokens, cache_read_tokens, output_tokens, seconds, exit, transcript_path, cost_usd, cache_write_tokens,
    cache_write_1h_tokens, session, mode, staffed, phase) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(r.plan, r.step, r.seat, r.rule_hash, r.provider, r.model, r.effort, r.fired.usage.input, r.fired.usage.cache,
      r.fired.usage.output, r.fired.seconds, r.exit, r.fired.transcript_path, r.fired.usage.cost ?? null, r.fired.usage.write ?? null,
      r.fired.usage.write_1h ?? null, r.fired.session ?? null, r.mode ?? null, r.staffed ?? null, r.phase ?? null)
  const id = Number(row.lastInsertRowid)
  price(db, id, models(r.fired.transcript_path))
  return id
}

function price(db: Db, id: number, usage: Models | null): number | null {
  if (usage !== null) return byModel(db, id, usage)
  return (db.prepare(`${PRICED} AND id = ? RETURNING cost_computed_usd`).get(id) as { cost_computed_usd: number | null } | undefined)?.cost_computed_usd ?? null
}

interface Rates { input: number; cache_write: number; cache_write_1h: number | null; cache_read: number; output: number }

const RATES = `SELECT input, cache_write, cache_write_1h, cache_read, output FROM prices
  WHERE provider = ? AND model = ? AND julianday(effective_from) <= julianday(?) ORDER BY julianday(effective_from) DESC LIMIT 1`

interface Seat { provider: string; model: string; at: string; cache_write_tokens: number | null; cache_write_1h_tokens: number | null }

/** Each model's tokens at its own rates in force at `runs.at`, or the seat model's; only the seat model's writes are 1-hour writes. */
function byModel(db: Db, id: number, usage: Models): number | null {
  const run = db.prepare('SELECT provider, model, at, cache_write_tokens, cache_write_1h_tokens FROM runs WHERE id = ?').get(id) as Seat
  const rates = (model: string): Rates | undefined => db.prepare(RATES).get(run.provider, model, run.at) as Rates | undefined
  const seat = rates(run.model)
  const hours = run.cache_write_1h_tokens
  let cost: number | null = null
  if (seat !== undefined && run.cache_write_tokens !== null && hours !== null) {
    cost = Object.entries(usage).reduce<number | null>((sum, [model, u]) => {
      const p = rates(model) ?? seat
      const hour = model === run.model ? Math.min(hours, u.cacheCreationInputTokens) : 0
      return sum === null || p.cache_write_1h === null ? null : sum + (u.inputTokens * p.input + (u.cacheCreationInputTokens - hour) * p.cache_write
        + hour * p.cache_write_1h + u.cacheReadInputTokens * p.cache_read + u.outputTokens * p.output) / 1e6
    }, 0)
  }
  db.prepare('UPDATE runs SET cost_computed_usd = ? WHERE id = ?').run(cost, id)
  return cost
}

export function repriced(db: Db): { priced: number; missing: number[] } {
  const runs = db.prepare('SELECT id, model, transcript_path, cost_computed_usd FROM runs WHERE cache_write_tokens IS NOT NULL ORDER BY id')
    .all() as { id: number; model: string; transcript_path: string; cost_computed_usd: number | null }[]
  const filled = runs.flatMap((r) => {
    const usage = models(r.transcript_path)
    return r.cost_computed_usd === null || Object.keys(usage ?? {}).some((m) => m !== r.model) ? [price(db, r.id, usage)] : []
  })
  const missing = db.prepare('SELECT id FROM runs WHERE cache_write_tokens IS NULL ORDER BY id').pluck().all() as number[]
  return { priced: filled.filter((cost) => cost !== null).length, missing }
}

export function runAt(db: Db, plan: number, step: number, seat: string, at: string): number {
  const row = db.prepare(`INSERT INTO runs (plan, step, seat, rule_hash, provider, model,
    effort, input_tokens, cache_read_tokens, output_tokens, seconds, exit, at, transcript_path)
    VALUES (?, ?, ?, ?, 'claude-agent-sdk', 'm', 'high', 0, 0, 0, 0, 0, ?, 'x.transcript.jsonl')`)
    .run(plan, step, seat, '0'.repeat(64), at)
  return Number(row.lastInsertRowid)
}

interface RunRow { id: number; plan: number; seat: string; staffed: string | null; step: number; exit: number; transcript_path: string; cost_usd: number | null }

export function runRows(db: Db): RunRow[] {
  return db.prepare('SELECT id, plan, seat, staffed, step, exit, transcript_path, cost_usd FROM runs ORDER BY id').all() as RunRow[]
}

export interface HandUps { decided: number; up: number }

export function handUps(db: Db, now: Date): HandUps {
  return db.prepare(`SELECT coalesce(sum(outcome = 'pass'), 0) AS decided, coalesce(sum(outcome IN ('needs_ceo', 'needs_coo')), 0) AS up
    FROM events WHERE kind IN ('director', 'coo_lite') AND julianday(at) >= julianday(?, '-7 day')`).get(now.toISOString()) as HandUps
}

export interface Fixes { settled: number; up: number }

export function fixes(db: Db, now: Date): Fixes {
  return db.prepare(`SELECT coalesce(sum(outcome = 'pass'), 0) AS settled, coalesce(sum(outcome = 'needs_coo'), 0) AS up
    FROM events WHERE kind = 'fixer' AND julianday(at) >= julianday(?, '-7 day')`).get(now.toISOString()) as Fixes
}

export function kindsOf(db: Db, plan: number): Pick<Event, 'kind' | 'outcome'>[] {
  return db.prepare('SELECT kind, outcome FROM events WHERE plan = ? ORDER BY id').all(plan) as Pick<Event, 'kind' | 'outcome'>[]
}

export function returns(db: Db, plan: number, pointer: string): string[] {
  const said = db.prepare(`SELECT (SELECT d.message FROM events d WHERE d.plan = s.plan AND d.kind = 'director' AND d.id > s.id ORDER BY d.id LIMIT 1)
    FROM events s WHERE s.plan = ? AND s.kind = 'stuck' AND s.outcome = 'escalate' AND s.pointer = ? ORDER BY s.id`).pluck().all(plan, pointer) as (string | null)[]
  return said.flatMap((m) => m?.startsWith('return: ') === true ? [m.slice('return: '.length)] : [])
}
