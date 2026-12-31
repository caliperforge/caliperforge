import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

it('0154 keeps plans rows, views, triggers and indexes', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0153-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0154')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  db.prepare(`INSERT INTO plans (pipe_id, template, state, queued_at, priority, lane, seat, origin, title, held_by, held_why, held_until)
    VALUES (1, 'pr_path', 'blocked_on_ceo', '2026-12-04', 3, 'fuzzrig', 'typescript_specialist',
      'https://github.com/caliperforge/fuzz-rig/issues/1', 't', 'ceo', 'why', '2026-12-11')`).run()
  const before = db.prepare('SELECT * FROM plans').all()
  expect(migrate(db, join(root, 'schema'))).toEqual(['0154_keychaindiff_lane.sql', '0155_memory_floor.sql', '0156_ci_private_actions.sql', '0157_paydesk_lane.sql', '0158_fuzzer_runs_path.sql', '0159_board_retired.sql', '0160_paydesk_runs_path.sql', '0161_retired_lanes.sql', '0162_long_job_retired.sql', '0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(migrate(db, join(root, 'schema'))).toEqual([])
  expect(db.prepare('SELECT * FROM plans').all()).toEqual(before)
  expect(() => db.prepare('SELECT * FROM outcomes').all()).not.toThrow()
  expect(() => db.prepare('SELECT * FROM queue_order').all()).not.toThrow()
  expect(db.prepare("SELECT type, name FROM sqlite_master WHERE tbl_name = 'plans' AND type IN ('index', 'trigger') ORDER BY name").all())
    .toEqual([
      { type: 'trigger', name: 'plans_comms_retired' },
      { type: 'trigger', name: 'plans_held_on_entry' },
      { type: 'trigger', name: 'plans_held_on_exit' },
      { type: 'trigger', name: 'plans_leave_batch_on_approval' },
      { type: 'index', name: 'plans_one_comms' },
      { type: 'index', name: 'plans_one_per_issue' },
      { type: 'trigger', name: 'plans_research_retired' },
    ])
})
