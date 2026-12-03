import { join } from 'node:path'
import { rules } from '../runner/rules.ts'
import { addRule, migrate, open, type Db } from '../store/index.ts'
import { addPipe } from '../store/plans.ts'

const VERDICTS = 2_550_000 // 255,000 today
export const PLANS = 30_000 // 3,000 today
const RUNS = 90_000 // 3 per plan
const EVENTS = 1_800_000 // 20 per run
const TICKS = 1_000_000 // 100,000 today
const TICK_LANES = 4_000_000 // 4 per tick
const PLAN_FILES = 300_000 // 10 per plan

export const STALE = '0'.repeat(64)
const AT = '2026-01-01T00:00:00Z'
const BATCH = 100_000

export function seed(path: string, root: string): Db {
  const db = open(path)
  migrate(db, join(root, 'schema'))
  db.transaction(() => { for (const rule of rules(root)) addRule(db, { ...rule, content_hash: STALE, loaded_at: AT }) })()
  addPipe(db, { name: 'internal', enabled: 1, window_start: '00:00', window_end: '23:59', max_concurrent: 1 })
  for (const [rows, insert] of inserts()) fill(db, rows, insert)
  return db
}

function inserts(): [number, string][] {
  const ranked = (from: string): string => `(SELECT row_number() OVER (ORDER BY id) - 1 AS k, id FROM ${from})`
  return [
    [PLANS, `INSERT INTO plans (id, pipe_id, template, state, queued_at, lane, seat, origin)
      SELECT i, (SELECT id FROM pipes WHERE name = 'internal'), 'pr_path', CASE i WHEN ${String(PLANS)} THEN 'running' ELSE 'done' END,
        '${AT}', 'machine', 'typescript_specialist', 'https://github.com/caliperforge/caliperforge/issues/' || i FROM n`],
    [RUNS, `INSERT INTO runs (id, plan, step, seat, rule_hash, provider, model, effort, input_tokens, cache_read_tokens, output_tokens,
        seconds, exit, at, transcript_path, mode)
      SELECT i, 1 + (i - 1) / ${String(RUNS / PLANS)}, 2, 'typescript_specialist', '${STALE}', 'claude-agent-sdk', 'claude-opus-5-5', 'high',
        0, 0, 0, 0, 0, '${AT}', 'run-' || i || '.transcript.jsonl', 'build' FROM n`],
    [EVENTS, `INSERT INTO events (plan, at, kind, actor, outcome, message, run)
      SELECT 1 + (i - 1) / ${String(EVENTS / PLANS)}, '${AT}', 'build', 'typescript_specialist', 'pass', 'built',
        1 + (i - 1) / ${String(EVENTS / RUNS)} FROM n`],
    [VERDICTS, `INSERT INTO verdicts (gate, kind, subject_digest, plan, step, outcome, rail_id, tokens, seconds)
      SELECT 'pre_review', 'rail', '${STALE}', 1 + (i - 1) / ${String(VERDICTS / PLANS)}, 3, 'pass', r.id, 0, 0
      FROM n JOIN ${ranked("rules WHERE kind = 'rail'")} r ON r.k = (n.i - 1) % (SELECT count(*) FROM rules WHERE kind = 'rail')`],
    [TICKS, `INSERT INTO ticks (id, at, hhmm, dry, pipes, fired, exit, note)
      SELECT i, '${AT}', '00:00', 0, ${String(TICK_LANES / TICKS)}, 0, 0, '' FROM n`],
    [TICK_LANES, `INSERT INTO tick_lanes (tick, pipe, free, startable)
      SELECT 1 + (i - 1) / ${String(TICK_LANES / TICKS)}, p.id, 1, 0
      FROM n JOIN ${ranked('pipes')} p ON p.k = (n.i - 1) % ${String(TICK_LANES / TICKS)}`],
    [PLAN_FILES, `INSERT INTO plan_files (plan, path, is_new, position)
      SELECT 1 + (i - 1) / ${String(PLAN_FILES / PLANS)}, 'src/f' || ((i - 1) % ${String(PLAN_FILES / PLANS)}) || '.ts', 0,
        (i - 1) % ${String(PLAN_FILES / PLANS)} FROM n`],
  ]
}

function fill(db: Db, rows: number, insert: string): void {
  for (let from = 1; from <= rows; from += BATCH) {
    const to = Math.min(from + BATCH - 1, rows)
    db.transaction(() => { db.exec(`WITH RECURSIVE n(i) AS (SELECT ${String(from)} UNION ALL SELECT i + 1 FROM n WHERE i < ${String(to)}) ${insert}`) })()
  }
}
