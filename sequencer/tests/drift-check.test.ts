import { expect, test } from 'vitest'
import { addFinding } from '../../store/drift.ts'
import { type Event, logged, runAt } from '../../store/events.ts'
import { addRule, type Db } from '../../store/index.ts'
import { ratchetRules } from '../../store/lanes.ts'
import { planById, putPlan } from '../../store/plans.ts'
import { fingerprint, refused } from '../../store/refusals.ts'
import { drift, Entry, recovered } from '../drift.ts'
import { COO, db, event, NOW, REGISTRY } from './drifting.ts'

test('switchOff', () => {
  const d = db()
  const entries = [COO, { name: 'desk', switch: { key: 'comms.site_dir' } }]
  event(d, '2026-10-03 09:00:00')
  d.exec("UPDATE settings SET value = '0' WHERE key = 'director.apply'")
  expect(drift(d, entries, NOW).map((r) => [r.name, r.state])).toEqual([['director', 'off'], ['desk', 'off']])
  d.exec("DELETE FROM settings WHERE key = 'director.apply'")
  expect(drift(d, entries, NOW)[0]).toEqual({ name: 'director', state: 'off', detail: 'director.apply is unset' })
})

test('staleRow', () => {
  const d = db(0)
  expect(drift(d, [COO], NOW)).toEqual([{ name: 'director', state: 'silent', detail: "no row in events WHERE kind = 'director'" }])
  event(d, '2026-09-30 10:00:00')
  expect(drift(d, [COO], NOW).map((r) => r.state)).toEqual(['stale'])
  expect(drift(d, [{ ...COO, gap: undefined }], NOW)).toEqual([])
  expect(drift(d, [{ ...COO, while: 'EXISTS (SELECT 1 FROM pipes WHERE enabled = 1)' }], NOW)).toEqual([])
})

test('fresh', () => {
  const d = db()
  event(d, '2026-10-02 10:00:00')
  expect(drift(d, [COO, { ...COO, name: 'six', gap: '24h' }], NOW)).toEqual([])
  expect(REGISTRY.map((e) => e.name)).toEqual(['director', 'fixer', 'swift_review', 'kotlin_review',
    'python_review', 'ruby_review', 'rust_review', 'go_review', 'php_review', 'typescript_review', 'empty_repo_hold', 'research_after_empty_build', 'split_measure_only', 'after_split_parent_met', 'github_read_bare_repo', 'greptile_cycle', 'maintainer_gated', 'signoff_one_card', 'signoff_commit_message','file_overlap_cross_repo', 'filed_resume_step', 'long_job_credential', 'intake_swallow_once', 'fetcher_search', 'measurer_fuzzrig', 'brief_writer', 'seed_no_overlap', 'brief_submodule_row', 'seat_tools_names_row', 'director_no_refile', 'limits_written', 'measure_output_kept', 'heavy_slot', 'stale_cover', 'files_row_prose', 'rulings_private', 'text_review',
    'writer_catchup', 'writer_log', 'writer_ship', 'writer_weekly', 'measure_compact', 'backup_prune', 'disk_floor', 'research_pr_path_moved', 'scratch_prune', 'director_widen_lane_cap', 'outbound_pr_guard', 'director_refile_family', 'rig_output_kept', 'handback_tree_moved', 'own_gradle_gate', 'growth_lead', 'growth_packet_empty', 'growth_packet_size', 'npm_ci_before_go', 'memory_wait', 'tick_overlap', 'ci_private_actions', 'research_reads_own_output', 'unstaged_deletion', 'web_specialist', 'go_specialist', 'php_specialist', 'ruby_specialist', 'python_specialist', 'lua_specialist', 'rust_specialist', 'gardener', 'records', 'dispositions', 'proposals',
    'ratchet_refuse', 'intake', 'stuck_plans', 'science_pull', 'director_look', 'typescript_specialist',
    'daily_learnings', 'review_examples', 'director_fix_reach', 'tick_deps', 'watch', 'director_widen', 'target_parked_once', 'director_ceiling',
    'close_landed', 'handback_not_done', 'ruling_files', 'needs_ceo_actor', 'build_cap', 'ready_proof_stuck', 'card_facts',
    'director_findings', 'director_rule_dropped', 'rule_to_build', 'blind_review', 'drift_recovered', 'drift_refile', 'capture_swallowed_once', 'design_lead', 'daily_live','site_data', 'site_pipe', 'lane_back_on', 'house_generator', 'design_on_main', 'earth_lodge_site', 'site_push', 'director_design_waive', 'gpg_lock_hold', 'bench_no_properties', 'fork_actions_off', 'director_repeat_return', 'fork_unrun', 'refile_carries', 'offline_hold', 'research_quote_text', 'research_moving_ref', 'ruling_unmoved', 'director_to_fixer', 'return_at', 'director_close_unbuilt', 'waits_closed_released','outside_records', 'base_recut', 'comms_not_a_post', 'bench_cost_wall', 'bench_degraded', 'fork_ready_ci', 'waive_resumes_stop', 'brief_title_set', 'ai_stance', 'live_tree_behind', 'weakened_ruled', 'park_lost_wait', 'bench_dry', 'phase_refused_twice', 'review_fence_refused', 'bench_grade_cannot_run', 'research_question_ruled', 'lane_fix_runs','filed_covered', 'greptile_every_head', 'greptile_silent', 'open_findings_at_signoff', 'throttle_no_stuck', 'director_silent_run', 'director_repark_held', 'plan_add_landed'])
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('build_cap')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('site_pipe')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('director_widen')
  expect(drift(d, REGISTRY.filter((e) => e.name === 'watch'), NOW)).toEqual([])
  expect(ratchetRules(d).mode).toBe('refuse')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('tick_deps')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('target_parked_once')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('ratchet_refuse')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('accepted_findings')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('filed_covered')
  event(d, '2026-10-02 11:00:00', 'push')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('round_commit_message')
  for (const bad of [{ gap: '2 days' }, { table: 'events;' }, { column: 'At' }]) {
    expect(() => Entry.parse({ name: 'x', ...bad })).toThrow()
  }
  const old = db()
  event(old, '2026-10-02 10:00:00', 'coo_lite')
  expect(drift(old, REGISTRY.filter((e) => e.name === 'director'), NOW)).toEqual([])
})

test('growth_lead is silent only after a growth plan', () => {
  const d = db()
  const growth = REGISTRY.filter((e) => e.name === 'growth_lead')
  const comms = (title: string, step: number) => d.exec(`INSERT INTO plans (pipe_id, template, state, queued_at, step, title)
    VALUES ((SELECT id FROM pipes WHERE name = 'comms'), 'comms', 'queued', '2026-10-01', ${String(step)}, '${title}')`)
  expect(drift(d, growth, NOW)).toEqual([])
  comms('scorecard 2026-09-28', 9)
  expect(drift(d, growth, NOW)).toEqual([])
  comms('growth 2026-10-01', 7)
  expect(drift(d, growth, NOW)).toEqual([{ name: 'growth_lead', state: 'silent', detail: "no row in runs WHERE seat = 'growth_lead'" }])
})

test('D4 a card opened without its sheet is seen', () => {
  const d = db()
  logged(d, { plan: 1, kind: 'card_facts', actor: 'signoff', outcome: 'pass', message: 'with fact sheet', pointer: null, run: null })
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('card_facts')
  logged(d, { plan: 1, kind: 'card_facts', actor: 'signoff', outcome: 'refuse', message: 'without fact sheet', pointer: null, run: null },
    '2026-10-02 10:00:00')
  expect(drift(d, REGISTRY, NOW).find((r) => r.name === 'card_facts')?.state).toBe('seen')
})

test('a hand-off with no step-2 or step-1 research build is seen', () => {
  const ruling = (d: Db, plan: number | null): number => logged(d, { plan, kind: 'director', actor: 'director', outcome: 'pass',
    message: "rule: x (out of the fixer's reach, so the builder takes it)", pointer: null, run: null }, '2026-10-02 10:00:00')
  const bare = db()
  ruling(bare, null)
  expect(drift(bare, REGISTRY, NOW).map((r) => r.name)).not.toContain('rule_to_build')
  const state = (step: number, seat: string, at: string): string | undefined => {
    const d = db()
    ruling(d, 1)
    addRule(d, { id: seat, kind: 'card', path: 'rules/roster.yaml', content_hash: '0'.repeat(64), loaded_at: '2026-09-22' })
    runAt(d, 1, step, seat, at)
    return drift(d, REGISTRY, NOW).find((r) => r.name === 'rule_to_build')?.state
  }
  expect(state(2, 'typescript_specialist', '2026-10-02 12:00:00')).toBeUndefined()
  expect(state(1, 'measurer', '2026-10-02 12:00:00')).toBeUndefined()
  expect(state(1, 'fetcher', '2026-10-02 12:00:00')).toBeUndefined()
  expect(state(1, 'researcher', '2026-10-02 12:00:00')).toBe('seen')
  expect(state(1, 'measurer', '2026-10-03 11:00:00')).toBe('seen')
})

test('a director run speaks if its event lands before other seats', () => {
  const silent = REGISTRY.filter((e) => e.name === 'director_silent_run')
  const states = (runs: [string, string][], events: [number, string, string][]): string[] => {
    const d = db()
    putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
    for (const seat of ['director', 'fixer', 'typescript_specialist']) {
      addRule(d, { id: seat, kind: 'card', path: 'rules/roster.yaml', content_hash: '0'.repeat(64), loaded_at: '2026-09-22' })
    }
    for (const [seat, at] of runs) runAt(d, 1, 2, seat, at)
    for (const [plan, kind, at] of events) logged(d, { plan, kind, actor: kind, outcome: 'pass', message: 'm', pointer: null, run: null }, at)
    return drift(d, silent, NOW).map((r) => r.state)
  }
  expect(states([['director', '2026-10-02 12:00:00'], ['fixer', '2026-10-02 12:01:00'], ['director', '2026-10-02 12:02:00']],
    [[1, 'fixer', '2026-10-02 12:01:30'], [1, 'director', '2026-10-02 12:02:18']])).toEqual([])
  expect(states([['director', '2026-10-02 12:00:00'], ['typescript_specialist', '2026-10-02 12:05:00']],
    [[1, 'director', '2026-10-02 12:06:00']])).toEqual(['seen'])
  expect(states([['director', '2026-10-02 12:00:00']], [])).toEqual(['seen'])
  expect(states([['director', '2026-10-02 12:00:00']], [[2, 'director', '2026-10-02 12:00:10']])).toEqual(['seen'])
  expect(states([['director', '2026-10-02 12:00:00']], [[1, 'director', '2026-10-02 12:00:10']])).toEqual([])
})

test('D1-D6 a fork left with Actions off a day is seen', () => {
  const off = REGISTRY.filter((e) => e.name === 'fork_actions_off')
  const OLD = 'caliperforge/widget has Actions off for its workflows: enable them at x, then cf return 3'
  const NEW = 'caliperforge/widget has Actions disabled: enable them at x, then cf return 3'
  const states = (after: [number, string, string] | null, at: string | null = '2026-10-02 10:00:00', now = NOW, plan = 3, message = OLD): string[] => {
    const d = db()
    putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
    putPlan(d, { id: 3, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
    logged(d, { plan, kind: 'ready', actor: 'tick', outcome: 'escalate', pointer: null, run: null, message }, at)
    if (after !== null) logged(d, { plan: after[0], kind: after[1], actor: 'ceo', outcome: 'pass', message: 'm', pointer: null, run: null }, after[2])
    return drift(d, off, now).map((r) => r.state)
  }
  expect(drift(db(), off, NOW)).toEqual([])
  for (const [plan, message] of [[3, OLD], [1, NEW]] as const) {
    expect(states([plan, 'return', '2026-10-02 12:00:00'], undefined, NOW, plan, message)).toEqual([])
    expect(states([plan, 'ready', '2026-10-02 12:00:00'], undefined, NOW, plan, message)).toEqual([])
    expect(states(null, undefined, NOW, plan, message)).toEqual(['seen'])
    expect(states([plan, 'return', '2026-10-04 10:00:00'], undefined, NOW, plan, message)).toEqual(['seen'])
    expect(states([2, 'return', '2026-10-02 12:00:00'], undefined, NOW, plan, message)).toEqual(['seen'])
  }
  expect(states(null, undefined, NOW, 1)).toEqual([])
  expect(states(null, null, new Date())).toEqual([])
})

test('D1-D4 only a network hold left unresumed 2h is seen', () => {
  const hold = REGISTRY.filter((e) => e.name === 'offline_hold')
  const states = (after: [number, string] | null, at: string | null = '2026-10-02 10:00:00', now = NOW): unknown[] => {
    const d = db()
    putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
    logged(d, { plan: 1, kind: 'step', actor: 'tick', outcome: 'pass', pointer: null, run: null,
      message: 'step 2 build: the network is down; the next tick tries again' }, at)
    if (after !== null) logged(d, { plan: after[0], kind: 'step', actor: 'tick', outcome: 'pass', message: 'm', pointer: null, run: null }, after[1])
    return drift(d, hold, now)
  }
  expect(states([1, '2026-10-02 11:00:00'])).toEqual([])
  expect(states(null)).toMatchObject([{ name: 'offline_hold', state: 'seen', newest: '2026-10-02 10:00:00' }])
  expect(states(null, null, new Date())).toEqual([])
  expect(states([2, '2026-10-02 11:00:00'])).toMatchObject([{ name: 'offline_hold', state: 'seen' }])
})

test('measure_output_kept quiet on a pass in the hour or long_job', () => {
  const kept = REGISTRY.filter((e) => e.name === 'measure_output_kept')
  const states = (after: [number, string, string | null, string][]): string[] => {
    const d = db()
    putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
    logged(d, { plan: 1, kind: 'check', actor: 'tick', outcome: 'refuse', pointer: null, run: null,
      message: "quote not in the run's output for x" }, '2026-10-02 10:00:00')
    for (const [plan, kind, pointer, at] of after) logged(d, { plan, kind, actor: 'tick', outcome: 'pass', message: 'm', pointer, run: null }, at)
    return drift(d, kept, NOW).map((r) => r.state)
  }
  expect(states([[1, 'check', 'step-2', '2026-10-02 10:05:00']])).toEqual([])
  expect(states([])).toEqual(['seen'])
  expect(states([[2, 'check', 'step-2', '2026-10-02 10:05:00']])).toEqual(['seen'])
  expect(states([[1, 'check', 'step-2', '2026-10-02 11:30:00']])).toEqual(['seen'])
  expect(states([[1, 'check', 'step-1', '2026-10-02 10:05:00']])).toEqual(['seen'])
  expect(states([[1, 'long_job', null, '2026-10-02 10:02:35'], [1, 'long_job', null, '2026-10-02 11:36:48'],
    [1, 'check', 'step-2', '2026-10-02 11:45:59']])).toEqual([])
  expect(states([[1, 'long_job', null, '2026-10-02 10:02:35']])).toEqual(['seen'])
  expect(states([[2, 'long_job', null, '2026-10-02 10:02:35'], [1, 'check', 'step-2', '2026-10-02 11:45:59']])).toEqual(['seen'])
  expect(states([[1, 'check', 'step-2', '2026-10-02 11:30:00'], [1, 'long_job', null, '2026-10-02 11:36:48']])).toEqual(['seen'])
  expect(states([[1, 'long_job', null, '2026-10-02 10:02:35'], [2, 'check', 'step-2', '2026-10-02 11:45:59']])).toEqual(['seen'])
})

test('D3 D4 a repeat ci.unrun on one sha is seen', () => {
  const d = db()
  const unrun = REGISTRY.filter((e) => e.name === 'fork_unrun')
  const log = (pointer: string | null): number =>
    logged(d, { plan: 1, kind: 'ci.unrun', actor: 'tick', outcome: 'pass', message: 'm', pointer, run: null }, '2026-10-02 10:00:00')
  log(null)
  log(null)
  log('a')
  log('b')
  expect(drift(d, unrun, NOW)).toEqual([])
  log('a')
  expect(drift(d, unrun, NOW).map((r) => r.state)).toEqual(['seen'])
})

test('D1 D2 a passing ci.unrun is not seen; a refused one is', () => {
  const d = db()
  const unrun = REGISTRY.filter((e) => e.name === 'fork_unrun')
  const log = (outcome: 'pass' | 'refuse'): number =>
    logged(d, { plan: 1, kind: 'ci.unrun', actor: 'tick', outcome, message: 'm', pointer: outcome, run: null }, '2026-10-02 10:00:00')
  log('pass')
  expect(drift(d, unrun, NOW)).toEqual([])
  log('refuse')
  expect(drift(d, unrun, NOW).map((r) => r.state)).toEqual(['seen'])
})

test('D3 an open fork_unrun finding recovers', () => {
  const d = db()
  const unrun = REGISTRY.filter((e) => e.name === 'fork_unrun')
  const id = addFinding(d, { name: 'fork_unrun', state: 'seen', detail: 'expected none' }, NOW)
  logged(d, { plan: 1, kind: 'ci.unrun', actor: 'tick', outcome: 'pass', message: 'm', pointer: 'a', run: null }, '2026-10-02 10:00:00')
  expect(recovered(d, unrun, drift(d, unrun, NOW), NOW)).toEqual([id])
})

test('D5 a research.moving_ref refusal is seen', () => {
  const d = db()
  const moving = REGISTRY.filter((e) => e.name === 'research_moving_ref')
  expect(drift(d, moving, new Date())).toEqual([])
  refused(d, { plan: 1, step: 1, fingerprint: fingerprint(1, ['research.moving_ref']), diff: null, span: 'research.moving_ref' })
  expect(drift(d, moving, new Date()).map((r) => r.state)).toEqual(['seen'])
  logged(d, { plan: 1, kind: 'research.unpinned', actor: 'tick', outcome: 'pass', message: 'm', pointer: null, run: null })
  expect(drift(d, moving, new Date())).toEqual([])
})

test('D1-D3 a line is quiet until its gap since added', () => {
  const line = [{ ...COO, gap: '7d', added: '2026-10-23' }]
  expect(drift(db(), line, new Date('2026-10-29T10:00:00Z'))).toEqual([])
  expect(drift(db(), line, new Date('2026-10-30T10:00:00Z')))
    .toEqual([{ name: 'director', state: 'silent', detail: "no row in events WHERE kind = 'director'" }])
  const d = db()
  event(d, '2026-10-01 10:00:00')
  expect(drift(d, line, new Date('2026-10-25T10:00:00Z')).map((r) => r.state)).toEqual(['stale'])
})

test('D1 a hand-closed halt gives no mended_by_commit finding', () => {
  const d = db()
  logged(d, { plan: 1, kind: 'halted', actor: 'tick', outcome: 'refuse', pointer: null, run: null,
    message: 'https://github.com/a/b/issues/1 is closed or has lost its lane label' }, '2026-10-02 10:00:00')
  expect(drift(d, REGISTRY, NOW).map((r) => r.name)).not.toContain('mended_by_commit')
})

test('github_read_bare_repo sees a bare repo refusal, not gitlab', () => {
  const bare = REGISTRY.filter((e) => e.name === 'github_read_bare_repo')
  const states = (repo: string): string[] => {
    const d = db()
    logged(d, { plan: 1, kind: 'github_read', actor: 'brief_writer', outcome: 'refuse', pointer: null, run: null,
      message: `${repo}@${'a'.repeat(40)} a: ${repo} is not github.com/<owner>/<repo>` }, '2026-10-02 10:00:00')
    return drift(d, bare, NOW).map((r) => r.state)
  }
  expect(states('o/r')).toEqual(['seen'])
  expect(states('gitlab.com/o/r')).toEqual([])
})

test('D2 a second swallowed before a back is seen', () => {
  const d = db()
  const once = REGISTRY.filter((e) => e.name === 'capture_swallowed_once')
  const read = (kind: string, at: string): number =>
    logged(d, { plan: 1, kind, actor: 'reachable', outcome: 'pass', message: 'm', pointer: null, run: null }, at)
  read('swallowed', '2026-10-02 10:00:00')
  read('back', '2026-10-02 11:00:00')
  read('swallowed', '2026-10-02 12:00:00')
  expect(drift(d, once, NOW)).toEqual([])
  read('swallowed', '2026-10-02 13:00:00')
  expect(drift(d, once, NOW).map((r) => r.state)).toEqual(['seen'])
})

test('intake_swallow_once: a repeat is seen unless a back between', () => {
  const d = db()
  const once = REGISTRY.filter((e) => e.name === 'intake_swallow_once')
  const read = (kind: string, at: string): number =>
    logged(d, { plan: null, kind, actor: 'intake', outcome: 'pass', message: 'a/b: x', pointer: 'a/b', run: null }, at)
  read('swallowed', '2026-10-02 10:00:00')
  read('back', '2026-10-02 10:10:00')
  read('swallowed', '2026-10-02 10:20:00')
  expect(drift(d, once, NOW)).toEqual([])
  read('swallowed', '2026-10-02 10:30:00')
  expect(drift(d, once, NOW).map((r) => r.state)).toEqual(['seen'])
})

test('weakened_ruled sees a ruling or a cap, not a pre-build park', () => {
  const ruled = REGISTRY.filter((e) => e.name === 'weakened_ruled')
  const log = (d: Db, kind: string, outcome: Event['outcome'], message: string, at: string): number =>
    logged(d, { plan: 1, kind, actor: kind === 'rails' ? 'tick' : kind === 'park' ? 'coo' : 'director', outcome, message, pointer: null, run: null }, at)
  const built = (d: Db): void => {
    addRule(d, { id: 'typescript_specialist', kind: 'card', path: 'rules/roster.yaml', content_hash: '0'.repeat(64), loaded_at: '2026-09-22' })
    runAt(d, 1, 2, 'typescript_specialist', '2026-10-01 12:00:00')
  }
  const d = db()
  log(d, 'park', 'pass', 'm', '2026-10-01 10:00:00')
  built(d)
  log(d, 'rails', 'refuse', 'test-weakened: x', '2026-10-02 09:00:00')
  expect(drift(d, ruled, NOW)).toEqual([])
  log(d, 'director', 'needs_coo', 'rule did not apply, x', '2026-10-02 09:05:00')
  log(d, 'rails', 'refuse', 'test-weakened: x', '2026-10-02 09:08:00')
  expect(drift(d, ruled, NOW)).toEqual([])
  log(d, 'director', 'pass', 'rule: x', '2026-10-02 09:06:11')
  log(d, 'rails', 'refuse', 'test-weakened: x', '2026-10-02 09:11:48')
  expect(drift(d, ruled, NOW)).toMatchObject([{ name: 'weakened_ruled', state: 'seen', newest: '2026-10-02 09:11:48' }])
  const after = db()
  built(after)
  log(after, 'park', 'pass', 'm', '2026-10-01 13:00:00')
  log(after, 'rails', 'refuse', 'test-weakened: x', '2026-10-02 09:00:00')
  expect(drift(after, ruled, NOW).map((r) => r.state)).toEqual(['seen'])
  const capped = db()
  putPlan(capped, { id: 2, pipe_id: planById(capped, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
  const cap = (plan: number, at: string): number =>
    logged(capped, { plan, kind: 'build_cap', actor: 'settle', outcome: 'needs_coo', message: 'm', pointer: null, run: null }, at)
  cap(1, '2026-10-02 08:00:00')
  log(capped, 'rails', 'refuse', 'test-weakened: x', '2026-10-02 09:00:00')
  cap(2, '2026-10-02 10:00:00')
  expect(drift(capped, ruled, NOW)).toEqual([])
  cap(1, '2026-10-02 10:00:00')
  expect(drift(capped, ruled, NOW)).toMatchObject([{ name: 'weakened_ruled', state: 'seen', newest: '2026-10-02 09:00:00' }])
})

test('weakened_ruled counts a ruling only on a weakened refusal', () => {
  const ruled = REGISTRY.filter((e) => e.name === 'weakened_ruled')
  const log = (d: Db, kind: string, actor: string, outcome: Event['outcome'], message: string, at: string): number =>
    logged(d, { plan: 1, kind, actor, outcome, message, pointer: null, run: null }, at)
  const rulings: [string, string, string][] = [['director', 'director', 'rule: x'], ['ruling', 'coo', 'x'], ['ruling', 'director', 'x']]
  for (const [kind, actor, message] of rulings) {
    const d = db()
    log(d, 'rails', 'tick', 'refuse', 'authority: x', '2026-10-02 09:00:00')
    log(d, kind, actor, 'pass', message, '2026-10-02 09:05:00')
    log(d, 'rails', 'tick', 'refuse', 'test-weakened: x', '2026-10-02 09:10:00')
    expect(drift(d, ruled, NOW)).toEqual([])
    log(d, kind, actor, 'pass', message, '2026-10-02 09:15:00')
    log(d, 'rails', 'tick', 'refuse', 'test-weakened: x', '2026-10-02 09:20:00')
    expect(drift(d, ruled, NOW)).toMatchObject([{ name: 'weakened_ruled', state: 'seen', newest: '2026-10-02 09:20:00' }])
  }
})

test("handback_tree_moved skips a filed ticket's resume_at wake", () => {
  const moved = REGISTRY.filter((e) => e.name === 'handback_tree_moved')
  const states = (filed: number | null, before = false): string[] => {
    const d = db()
    putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'comms', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
    const log = (plan: number, kind: string, outcome: Event['outcome'], message: string): number =>
      logged(d, { plan, kind, actor: 'tick', outcome, message, pointer: null, run: null }, '2026-10-02 10:00:00')
    if (before) log(1, 'resume_at', 'pass', 'step 2')
    log(1, 'rails', 'escalate', 'completion-audit: cannot-be-done: x')
    if (filed !== null) {
      log(filed, 'director', 'pass', 'file: x')
      log(filed, 'resume_at', 'pass', 'step 2')
    }
    log(1, 'return', 'pass', 'step 3 → 2')
    return drift(d, moved, NOW).map((r) => r.state)
  }
  expect(states(1)).toEqual([])
  expect(states(null)).toEqual(['seen'])
  expect(states(null, true)).toEqual(['seen'])
  expect(states(2)).toEqual(['seen'])
})
