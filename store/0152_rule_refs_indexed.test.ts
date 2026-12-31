import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const indexed = [['verdicts', 'verdicts_by_rail', 'rail_id'], ['runs', 'runs_by_seat', 'seat'], ['deliverables', 'deliverables_by_seat', 'seat']] as const

it('0152 indexes each rules reference and keeps every row', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0151-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0152')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  db.pragma('foreign_keys = OFF')
  db.exec(`INSERT INTO rules VALUES ('rail', 'rail', 'rules/rails.yaml', printf('%064d', 0), '2026-12-03'),
      ('seat', 'card', 'rules/seats.yaml', printf('%064d', 0), '2026-12-03');
    INSERT INTO verdicts (gate, kind, subject_digest, plan, step, outcome, rail_id, tokens, seconds)
      VALUES ('pre_review', 'rail', printf('%064d', 0), 1, 3, 'pass', 'rail', 0, 0);
    INSERT INTO runs (plan, step, seat, rule_hash, provider, model, effort, input_tokens, cache_read_tokens, output_tokens, seconds, exit,
      transcript_path, mode) VALUES (1, 2, 'seat', printf('%064d', 0), 'claude-agent-sdk', 'm', 'high', 1, 2, 3, 4, 0, 'r.transcript.jsonl', 'build');
    INSERT INTO deliverables (plan_id, step, seat, diff_digest, state, tests_pass, byte_identical_elsewhere, fork_ci_green, bot_clean,
      target_warm, evidence) VALUES (1, 2, 'seat', printf('%064d', 0), 'built', 0, 0, 0, 0, 0, 'https://x');`)
  const rows = () => indexed.map(([table]) => db.prepare(`SELECT * FROM ${table}`).all())
  const before = rows()
  expect(migrate(db, join(root, 'schema'))).toEqual(['0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(db.pragma('user_version', { simple: true })).toBe(172)
  expect(migrate(db, join(root, 'schema'))).toEqual([])
  expect(rows()).toEqual(before)
  for (const [table, index, column] of indexed) {
    expect((db.pragma(`index_list(${table})`) as { name: string }[]).map((i) => i.name)).toContain(index)
    expect((db.pragma(`index_info(${index})`) as { name: string }[]).map((c) => c.name)).toEqual([column])
  }
  db.pragma('foreign_keys = ON')
  expect(() => db.exec("DELETE FROM rules WHERE id = 'rail'")).toThrow(/FOREIGN KEY/)
})
