import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { record } from './bench.ts'
import { decided } from './decisions.ts'
import { migrate, open } from './index.ts'
import { pipeNamed, putPlan, waiting, type Wait } from './plans.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

it('0163 nulls bench waits and keeps bench rows', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0162-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0163')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  const reasons = ['bench_score_busy' as Wait, 'bench_night' as Wait]
  for (const [i, why] of reasons.entries()) {
    putPlan(db, { id: i + 1, pipe_id: Number(pipeNamed(db, 'bench')?.id), target_id: null, template: 'bench', state: 'queued', queued_at: '2026-12-01T00:00:00.000Z', step: 2, retries: 0 })
    waiting(db, [{ plan: i + 1, why }])
    decided(db, { plan: i + 1, step: 2, wait_reason: why, verb: 'next', why: 'waits', evidence: null, tokens: 3 }, '2026-12-01 00:00:00')
  }
  decided(db, { plan: 1, step: 2, wait_reason: 'file_overlap', verb: 'next', why: 'shares a file', evidence: 'e', tokens: 0 }, '2026-12-02 00:00:00')
  record(db, { plan: 1, target: 't', generator: 'g', catches: 1, false_positives: 0, untested: 2, tokens: 10, seconds: 5, x_ray: 1,
    pre_fix_calls: null, fix_calls: null, not_powered: null, gross_usd: 1.5, net_usd: 0.5 })
  const plans = db.prepare('SELECT * FROM plans ORDER BY id').all() as Record<string, unknown>[]
  const decisions = db.prepare('SELECT * FROM decisions ORDER BY id').all() as Record<string, unknown>[]
  const scores = db.prepare('SELECT * FROM bench_scorecard').all()
  expect(plans.map((p) => p.wait_reason)).toEqual(reasons)

  expect(migrate(db, join(root, 'schema'))).toEqual(['0163_bench_waits_dropped.sql', '0164_refuzz_retired.sql', '0165_bench_runs_path.sql', '0166_research_retired.sql', '0167_disk_floor.sql', '0168_scratch_prune_on.sql', '0169_comms_retired.sql', '0170_reports_out.sql', '0171_site_pipe_dropped.sql', '0172_prices_opus_56.sql'])
  expect(db.prepare('SELECT * FROM plans ORDER BY id').all()).toEqual(plans.map((p) => ({ ...p, wait_reason: null })))
  expect(db.prepare('SELECT * FROM decisions ORDER BY id').all())
    .toEqual(decisions.map((d) => ({ ...d, wait_reason: d.wait_reason === 'file_overlap' ? 'file_overlap' : 'over_cap' })))
  expect(db.prepare('SELECT * FROM bench_scorecard').all()).toEqual(scores)
  expect(db.prepare("SELECT type, name FROM sqlite_master WHERE tbl_name IN ('plans', 'decisions') AND type IN ('index', 'trigger') ORDER BY name").all())
    .toEqual([
      { type: 'index', name: 'decisions_by_plan' },
      { type: 'trigger', name: 'plans_comms_retired' },
      { type: 'trigger', name: 'plans_held_on_entry' },
      { type: 'trigger', name: 'plans_held_on_exit' },
      { type: 'trigger', name: 'plans_leave_batch_on_approval' },
      { type: 'index', name: 'plans_one_comms' },
      { type: 'index', name: 'plans_one_per_issue' },
      { type: 'trigger', name: 'plans_research_retired' },
    ])
  expect(() => db.prepare('SELECT * FROM outcomes').all()).not.toThrow()
})
