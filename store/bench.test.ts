import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { planRow } from '../runner/index.ts'
import { live, record, scores, setUntested, supersede, underpowered, type Score } from './bench.ts'
import { migrate, open, type Db } from './index.ts'
import { get } from './lanes.ts'
import { addPlan, pipeNamed } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function db(): Db {
  const db = open(':memory:')
  migrate(db, join(root, 'schema'))
  return db
}

const fizz = { target: 'euler-earn-m01', generator: 'fizz', catches: 3, false_positives: 1, untested: 2, tokens: 4200, seconds: 61.5, x_ray: 1 as const,
  pre_fix_calls: 505660, fix_calls: 505660, not_powered: null, gross_usd: 7, net_usd: 1 }

const UNCOSTED = { gross_usd: null, net_usd: null }

/** `record` on a database migrated before 0139, which has no cost columns. */
function uncosted(d: Db, s: Score): void {
  d.prepare(`INSERT INTO bench_scorecard (plan, target, generator, catches, false_positives, untested, tokens, seconds, x_ray, pre_fix_calls, fix_calls,
    not_powered) VALUES (@plan, @target, @generator, @catches, @false_positives, @untested, @tokens, @seconds, @x_ray, @pre_fix_calls, @fix_calls, @not_powered)`).run(s)
}

/** A database migrated through every schema file before `version`. */
function before(version: string): Db {
  const old = mkdtempSync(join(tmpdir(), `cf-${version}-`))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < version)) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const d = open(':memory:')
  migrate(d, old)
  return d
}

/** A running plan on `research`, for a store cut before 0166 renamed it `fire`. */
function early(d: Db): number {
  return addPlan(d, { pipe_id: Number(pipeNamed(d, 'research')?.id), target_id: null, template: 'research', state: 'running',
    queued_at: new Date().toISOString(), step: 0, lane: null, seat: null, origin: null })
}

it('D1 record for fizz reads back as the one row', () => {
  const d = db()
  const score: Score = { plan: planRow(d), ...fizz }
  record(d, score)
  expect(scores(d)).toEqual([score])
})

it('D2 refuses a second row per plan and an unknown plan', () => {
  const d = db()
  const plan = planRow(d)
  record(d, { plan, ...fizz })
  expect(() => record(d, { plan, ...fizz })).toThrow(/UNIQUE/)
  expect(() => record(d, { plan: plan + 1, ...fizz })).toThrow(/FOREIGN KEY/)
})

it('D3 refuses negative counts and empty names', () => {
  const d = db()
  const plan = planRow(d)
  for (const bad of [{ catches: -1 }, { false_positives: -1 }, { untested: -1 }, { tokens: -1 }, { seconds: -0.5 }, { target: '' }, { generator: '' },
    { x_ray: 2 as 1 }, { gross_usd: -1 }, { net_usd: -0.5 }]) {
    expect(() => record(d, { plan, ...fizz, ...bad })).toThrow(/CHECK/)
  }
})

it('setUntested sets the one plan row', () => {
  const d = db()
  const [one, two] = [planRow(d), planRow(d)]
  record(d, { plan: one, ...fizz, untested: null })
  record(d, { plan: two, ...fizz, untested: null })
  setUntested(d, one, 4)
  expect(scores(d).map((s) => s.untested)).toEqual([4, null])
})

it('D1 D4 migrates once to 172 with one bench_scorecard table', () => {
  const d = open(':memory:')
  expect(migrate(d, join(root, 'schema')).at(-1)).toBe('0172_prices_opus_56.sql')
  expect(migrate(d, join(root, 'schema'))).toEqual([])
  expect(d.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'bench_scorecard'").get()).toEqual({ n: 1 })
  expect(d.pragma('user_version', { simple: true })).toBe(172)
  expect(get(d, 'bench.score_seconds')).toBe('7200')
})

it('0139 reads a 0138 row as NULL costs, every column kept', () => {
  const d = before('0139')
  const old: Score = { plan: early(d), ...fizz, ...UNCOSTED }
  uncosted(d, old)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(scores(d)).toEqual([old])
})

it('accepts the three phase misses, refuses short', () => {
  const d = db()
  const misses = ['context_missed', 'scaffold_missed', 'coverage_missed'] as const
  for (const why of misses) record(d, { plan: planRow(d), ...fizz, not_powered: why })
  expect(scores(d).map((s) => s.not_powered)).toEqual(misses)
  expect(() => record(d, { plan: planRow(d), ...fizz, not_powered: 'short' as 'wall' })).toThrow(/CHECK/)
})

it('0137 keeps every 0136 row, live or superseded', () => {
  const d = before('0137')
  const [one, two] = [early(d), early(d)]
  const reasons = [null, 'wall', 'reduced_generate', 'few_properties', 'pre_fix_calls', 'fix_calls', 'compile_failed']
  const old: Score[] = reasons.map((why) => ({ plan: one, ...fizz, ...UNCOSTED, not_powered: why as Score['not_powered'] }))
  for (const score of old) {
    uncosted(d, score)
    supersede(d, one)
  }
  const live: Score = { plan: two, ...fizz, ...UNCOSTED, not_powered: 'compile_failed' }
  uncosted(d, live)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(scores(d)).toEqual([...old, live])
  expect(underpowered(d)).toEqual([live])
  expect(() => record(d, { plan: two, ...fizz })).toThrow(/UNIQUE/)
  expect(supersede(d, two)).toBe(old.length + 1)
})

it('1645b D4 accepts compile_failed, refuses short', () => {
  const d = db()
  const score: Score = { plan: planRow(d), ...fizz, not_powered: 'compile_failed' }
  record(d, score)
  expect(scores(d)).toEqual([score])
  expect(() => record(d, { plan: planRow(d), ...fizz, not_powered: 'short' as 'wall' })).toThrow(/CHECK/)
})

it('1645b D5 0120 keeps every 0119 row, live or superseded', () => {
  const d = before('0120')
  const [one, two] = [early(d), early(d)]
  const reasons = [null, 'wall', 'reduced_generate', 'few_properties', 'pre_fix_calls', 'fix_calls']
  const old: Score[] = reasons.map((why) => ({ plan: one, ...fizz, ...UNCOSTED, not_powered: why as Score['not_powered'] }))
  for (const score of old) {
    uncosted(d, score)
    supersede(d, one)
  }
  const live: Score = { plan: two, ...fizz, ...UNCOSTED, not_powered: 'few_properties' }
  uncosted(d, live)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0120_bench_compile_failed.sql', '0121_refuzz_pipe.sql', '0122_bench_night.sql', '0123_runs_phase.sql', '0124_refusal_base.sql', '0125_prices_sonnet.sql', '0126_outcomes_cancelled.sql', '0127_precedents.sql', '0128_precedent_url.sql', '0129_precedent_rows.sql', '0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(scores(d)).toEqual([...old, live])
  expect(underpowered(d)).toEqual([live])
  expect(() => record(d, { plan: two, ...fizz })).toThrow(/UNIQUE/)
  expect(supersede(d, two)).toBe(old.length + 1)
})

it('D5 accepts the five reasons, refuses short', () => {
  const d = db()
  for (const why of ['wall', 'reduced_generate', 'few_properties', 'pre_fix_calls', 'fix_calls'] as const) record(d, { plan: planRow(d), ...fizz, not_powered: why })
  expect(scores(d).map((s) => s.not_powered)).toEqual(['wall', 'reduced_generate', 'few_properties', 'pre_fix_calls', 'fix_calls'])
  expect(() => record(d, { plan: planRow(d), ...fizz, not_powered: 'short' as 'wall' })).toThrow(/CHECK/)
})

it('D5 0119 keeps every 0118 row, live or superseded', () => {
  const d = before('0119')
  const [one, two] = [early(d), early(d)]
  const old: Score[] = [null, 'wall', 'reduced_generate', 'pre_fix_calls', 'fix_calls'].map((why) => ({ plan: one, ...fizz, ...UNCOSTED,
    not_powered: why as Score['not_powered'] }))
  for (const score of old) {
    uncosted(d, score)
    supersede(d, one)
  }
  const live: Score = { plan: two, ...fizz, ...UNCOSTED, not_powered: 'fix_calls' }
  uncosted(d, live)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0119_bench_few_properties.sql', '0120_bench_compile_failed.sql', '0121_refuzz_pipe.sql', '0122_bench_night.sql', '0123_runs_phase.sql', '0124_refusal_base.sql', '0125_prices_sonnet.sql', '0126_outcomes_cancelled.sql', '0127_precedents.sql', '0128_precedent_url.sql', '0129_precedent_rows.sql', '0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(scores(d)).toEqual([...old, live])
  expect(underpowered(d)).toEqual([live])
  expect(() => record(d, { plan: two, ...fizz })).toThrow(/UNIQUE/)
  expect(supersede(d, two)).toBe(old.length + 1)
})

it('D2 0118 reads an 0117 row by its calls a side', () => {
  const d = before('0118')
  const insert = d.prepare(`INSERT INTO bench_scorecard (plan, target, generator, catches, false_positives, untested, tokens, seconds, x_ray,
    pre_fix_calls, fix_calls) VALUES (?, 'a', 'fizz', 1, 0, 0, 10, 1.5, 1, ?, ?)`)
  for (const [pre, fix] of [[69467, 69467], [505660, 505660], [505660, 1000]]) insert.run(early(d), pre, fix)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0118_bench_not_powered.sql', '0119_bench_few_properties.sql', '0120_bench_compile_failed.sql', '0121_refuzz_pipe.sql', '0122_bench_night.sql', '0123_runs_phase.sql', '0124_refusal_base.sql', '0125_prices_sonnet.sql', '0126_outcomes_cancelled.sql', '0127_precedents.sql', '0128_precedent_url.sql', '0129_precedent_rows.sql', '0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(scores(d).map((s) => s.not_powered)).toEqual(['pre_fix_calls', null, 'fix_calls'])
})

it('D1 0117 reads an 0116 row as NULL calls, refuses -1', () => {
  const d = before('0117')
  const plan = early(d)
  d.prepare(`INSERT INTO bench_scorecard (plan, target, generator, catches, false_positives, untested, tokens, seconds, x_ray)
    VALUES (?, 'a', 'fizz', 1, 0, 0, 10, 1.5, 1)`).run(plan)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0117_bench_calls.sql', '0118_bench_not_powered.sql', '0119_bench_few_properties.sql',
    '0120_bench_compile_failed.sql', '0121_refuzz_pipe.sql', '0122_bench_night.sql', '0123_runs_phase.sql', '0124_refusal_base.sql', '0125_prices_sonnet.sql', '0126_outcomes_cancelled.sql', '0127_precedents.sql', '0128_precedent_url.sql', '0129_precedent_rows.sql', '0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(scores(d)).toMatchObject([{ plan, pre_fix_calls: null, fix_calls: null }])
  for (const bad of [{ pre_fix_calls: -1 }, { fix_calls: -1 }]) {
    expect(() => record(d, { plan: planRow(d), ...fizz, ...bad })).toThrow(/CHECK/)
  }
})

it('D2 calls of 69467 a side read back through scores', () => {
  const d = db()
  const score: Score = { plan: planRow(d), ...fizz, pre_fix_calls: 69467, fix_calls: 69467 }
  record(d, score)
  expect(scores(d)).toEqual([score])
})

it('D6 underpowered lists live rows with a reason only', () => {
  const d = db()
  const [low, high, walled, old] = [planRow(d), planRow(d), planRow(d), planRow(d)]
  record(d, { plan: low, ...fizz, pre_fix_calls: 69467, fix_calls: 69467, not_powered: 'pre_fix_calls' })
  record(d, { plan: high, ...fizz })
  record(d, { plan: walled, ...fizz, pre_fix_calls: null, fix_calls: null, not_powered: 'wall' })
  record(d, { plan: old, ...fizz, fix_calls: 1000, not_powered: 'fix_calls' })
  supersede(d, old)
  expect(underpowered(d).map((s) => [s.plan, s.not_powered])).toEqual([[low, 'pre_fix_calls'], [walled, 'wall']])
})

it('live lists rows not superseded, in id order', () => {
  const d = db()
  const [one, two, three] = [planRow(d), planRow(d), planRow(d)]
  record(d, { plan: two, ...fizz })
  record(d, { plan: one, ...fizz })
  supersede(d, one)
  record(d, { plan: one, ...fizz, catches: 5 })
  record(d, { plan: three, ...fizz, not_powered: 'wall' })
  expect(live(d).map((s) => [s.plan, s.catches])).toEqual([[two, 3], [one, 5], [three, 3]])
})

it('D4 a live row beside a superseded one is kept', () => {
  const d = db()
  const plan = planRow(d)
  expect(supersede(d, plan)).toBeNull()
  const old = record(d, { plan, ...fizz })
  expect(supersede(d, plan)).toBe(old)
  record(d, { plan, ...fizz, catches: 5 })
  expect(scores(d).map((s) => s.catches)).toEqual([3, 5])
  expect(() => record(d, { plan, ...fizz })).toThrow(/UNIQUE/)
  expect(() => d.prepare('UPDATE bench_scorecard SET superseded = 2').run()).toThrow(/CHECK/)
})
