import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { planRow } from '../runner/index.ts'
import { decided, decisions, type Decision } from './decisions.ts'
import { migrate, open, type Db } from './index.ts'
import { get } from './lanes.ts'
import { addPlan, pipeNamed, planById, planRows, waiting, type Wait } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function before(version: string): Db {
  const old = mkdtempSync(join(tmpdir(), `cf-${version}-`))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < version)) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const d = open(':memory:')
  migrate(d, old)
  return d
}

function latest(): Db {
  const d = open(':memory:')
  migrate(d, join(root, 'schema'))
  return d
}

function issued(d: Db, pipe: number): number {
  return addPlan(d, { pipe_id: pipe, target_id: null, template: 'pr_path', state: 'queued', queued_at: '2026-11-08T00:00:00.000Z',
    lane: 'research', seat: 'research', origin: 'https://github.com/o/r/issues/1', step: 0 })
}

/** A running plan on `research`, for a store cut before 0166 renamed it `fire`. */
function early(d: Db): number {
  return addPlan(d, { pipe_id: Number(pipeNamed(d, 'research')?.id), target_id: null, template: 'research', state: 'running',
    queued_at: '2026-11-08T00:00:00.000Z', step: 0, lane: null, seat: null, origin: null })
}

const row = (plan: number, wait_reason: Decision['wait_reason']): Decision =>
  ({ plan, step: 0, wait_reason, verb: 'next', why: 'waits on its job', evidence: null, tokens: 0 })

it('plans and decisions store long_job', () => {
  const d = before('0142')
  const plan = early(d)
  const why = 'long_job' as Wait
  waiting(d, [{ plan, why }])
  expect(d.prepare('SELECT wait_reason FROM plans WHERE id = ?').pluck().get(plan)).toBe('long_job')
  decided(d, row(plan, why))
  expect(decisions(d, plan)).toEqual([row(plan, why)])
})

it('an unlisted wait reason is refused by both tables', () => {
  const d = latest()
  const plan = planRow(d)
  const why = 'long_jobs' as Wait
  expect(() => { waiting(d, [{ plan, why }]) }).toThrow(/CHECK constraint/)
  expect(() => decided(d, row(plan, why))).toThrow(/CHECK constraint/)
})

it('research.long_job_seconds reads 14400', () => {
  expect(get(before('0142'), 'research.long_job_seconds')).toBe('14400')
})

it('0141 keeps a 0140 plan and decision, one plan per issue', () => {
  const d = before('0141')
  const plan = issued(d, planById(d, early(d)).pipe_id)
  waiting(d, [{ plan, why: 'file_overlap' }])
  decided(d, row(plan, 'file_overlap'), '2026-11-08 00:00:00')
  const plans = planRows(d)
  expect(migrate(d, join(root, 'schema'))).toEqual(['0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(planRows(d)).toEqual(plans)
  expect(decisions(d, plan)).toEqual([row(plan, 'file_overlap')])
  expect(() => issued(d, planById(d, plan).pipe_id)).toThrow(/UNIQUE/)
})
