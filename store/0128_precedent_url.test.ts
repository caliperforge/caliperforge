import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const at0127 = () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0127-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0128')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  return db
}

it('D1 0128 empties the precedent rows 0127 held', () => {
  const db = at0127()
  db.prepare(`INSERT INTO precedent_sources (repo, number, title, merged_at, merger, files, issues)
    VALUES ('o/r', 7, 't', '2026-10-07T00:00:00Z', NULL, '[]', '[]')`).run()
  db.prepare(`INSERT INTO precedent_threads (repo, number, kind, author, role, text, path, line)
    VALUES ('o/r', 7, 'review', 'x', 'contributor', 'why', NULL, NULL)`).run()
  expect(migrate(db, join(root, 'schema'))).toEqual(['0128_precedent_url.sql', '0129_precedent_rows.sql', '0130_precedent_open.sql', '0131_openings.sql', '0132_escapes.sql', '0133_precedent_findings.sql', '0134_parity.sql', '0135_runs_mode_handback.sql', '0136_openings_mismatch.sql', '0137_bench_phase_missed.sql', '0138_bench_cost_wall.sql', '0139_bench_gross_net.sql', '0140_bench_score_seconds.sql', '0141_long_job.sql', '0142_refuzz_night.sql', '0143_bench_report_only.sql', '0144_gardens_clean.sql', '0145_events_start.sql', '0146_scrolls_lane.sql', '0147_fuzzrig_lane.sql', '0148_board_weekly.sql', '0149_measure_compact.sql', '0150_backup_prune.sql', '0151_scratch_prune.sql', '0152_rule_refs_indexed.sql', '0153_health_readings.sql', '0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(db.prepare('SELECT count(*) FROM precedent_sources').pluck().get()).toBe(0)
  expect(db.prepare('SELECT count(*) FROM precedent_threads').pluck().get()).toBe(0)
})

it('D4 a thread row without url fails on NOT NULL', () => {
  const db = at0127()
  migrate(db, join(root, 'schema'))
  db.prepare(`INSERT INTO precedent_sources (repo, number, title, merged_at, merger, files, issues)
    VALUES ('o/r', 7, 't', '2026-10-07T00:00:00Z', NULL, '[]', '[]')`).run()
  expect(() => db.prepare(`INSERT INTO precedent_threads (repo, number, kind, author, role, text, path, line)
    VALUES ('o/r', 7, 'review', 'x', 'contributor', 'why', NULL, NULL)`).run()).toThrow('NOT NULL constraint failed: precedent_threads.url')
})
