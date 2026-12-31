import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const at0129 = () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0129-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0130')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  return db
}

const SOURCE = `INSERT INTO precedent_sources (repo, number, title, merged_at, merger, files, issues)
  VALUES ('o/r', ?, 't', ?, 'boss', '["a.ts"]', '[3]')`

it('D5 0130 keeps 0129 rows and accepts a NULL merged_at', () => {
  const db = at0129()
  db.prepare(SOURCE).run(7, '2026-10-07T00:00:00Z')
  db.prepare(`INSERT INTO precedent_threads (repo, number, kind, author, role, text, path, line, url)
    VALUES ('o/r', 7, 'inline', 'x', 'contributor', 'why', 'a.ts', 4, 'https://github.com/o/r/pull/7#discussion_r1')`).run()
  expect(() => db.prepare(SOURCE).run(8, null)).toThrow('NOT NULL constraint failed: precedent_sources.merged_at')
  const rows = () => [db.prepare('SELECT * FROM precedent_sources').all(), db.prepare('SELECT * FROM precedent_threads').all()]
  const before = rows()
  expect(migrate(db, join(root, 'schema'))).toEqual(['0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(rows()).toEqual(before)
  db.prepare(SOURCE).run(8, null)
  expect(db.prepare('SELECT merged_at FROM precedent_sources WHERE number = 8').pluck().get()).toBeNull()
})
