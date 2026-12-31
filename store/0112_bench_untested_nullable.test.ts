import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { planRow } from '../runner/index.ts'
import { record, scores } from './bench.ts'
import { migrate, open } from './index.ts'
import { addPlan, pipeNamed } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

it('D4 0112 keeps an 0111 row and admits untested NULL', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0111-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0112')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  const plan = addPlan(db, { pipe_id: Number(pipeNamed(db, 'research')?.id), target_id: null, template: 'research', state: 'running',
    queued_at: new Date().toISOString(), step: 0, lane: null, seat: null, origin: null })
  db.prepare(`INSERT INTO bench_scorecard (plan, target, generator, catches, false_positives, untested, tokens, seconds, x_ray)
    VALUES (?, 'a', 'fizz', 1, 0, 0, 10, 1.5, 1)`).run(plan)
  const before = db.prepare('SELECT * FROM bench_scorecard').all()
  expect(migrate(db, join(root, 'schema'))).toEqual(['0112_bench_untested_nullable.sql', '0113_bench_score_busy.sql', '0114_bench_rescore.sql', '0115_records_outside.sql', '0116_records_ball.sql', '0117_bench_calls.sql', '0118_bench_not_powered.sql', '0119_bench_few_properties.sql', '0120_bench_compile_failed.sql', '0121_refuzz_pipe.sql', '0122_bench_night.sql', '0123_runs_phase.sql', '0124_refusal_base.sql', '0125_prices_sonnet.sql', '0126_outcomes_cancelled.sql', '0127_precedents.sql', '0128_precedent_url.sql', '0129_precedent_rows.sql', '0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(db.prepare('SELECT * FROM bench_scorecard').all()).toEqual(before.map((row) => ({ ...(row as object), superseded: 0, pre_fix_calls: null, fix_calls: null,
    not_powered: 'pre_fix_calls', gross_usd: null, net_usd: null })))
  const next = { plan: planRow(db), target: 'b', generator: 'fizz', catches: 0, false_positives: 0, untested: null, tokens: 0, seconds: 0, x_ray: null,
    pre_fix_calls: null, fix_calls: null, not_powered: null, gross_usd: null, net_usd: null }
  record(db, next)
  expect(scores(db).at(-1)).toEqual(next)
  for (const bad of [{ untested: -1 }, { x_ray: 2 as 1 }]) {
    expect(() => record(db, { ...next, plan: planRow(db), ...bad })).toThrow(/CHECK/)
  }
  expect(() => record(db, next)).toThrow(/UNIQUE/)
})
