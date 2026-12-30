import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import { expect, test } from 'vitest'
import { registered } from '../../runner/rules.ts'
import { addRun } from '../../store/brief.ts'
import { decided } from '../../store/decisions.ts'
import { addSetting } from '../../store/drift.ts'
import { logged, runAt } from '../../store/events.ts'
import { addRule, type Db } from '../../store/index.ts'
import { enable } from '../../store/lanes.ts'
import { addPart } from '../../store/parts.ts'
import { addPlan, advance, briefed, planById, putPlan } from '../../store/plans.ts'
import { refusalAt } from '../../store/refusals.ts'
import { addReview, type Verdict } from '../../store/verdict.ts'
import { drift, type Drifted, Entry, mechanisms } from '../drift.ts'
import { registry } from '../registry.ts'
import { git } from '../workspace.ts'
import { db, NOW, REGISTRY } from './drifting.ts'
import { world } from './world.ts'

const FIXER = REGISTRY.filter((e) => e.name === 'fixer')

function live(): Db {
  const d = db()
  addSetting(d, { key: 'fixer.mode', value: 'live', who: 'ceo', origin_kind: 'ruling', origin_ref: 't', set_at: '2026-10-01' })
  return d
}

function act(d: Db, at: string, actor = 'fixer'): void {
  logged(d, { plan: 1, kind: 'return', actor, outcome: 'pass', message: 'm', pointer: null, run: null }, at)
}

function asked(d: Db, at: string, why = 'fix: x'): void {
  decided(d, { plan: 1, step: 0, wait_reason: 'blocked_on_ceo', verb: 'ask_coo', why, evidence: null, tokens: 0 }, at)
}

function root(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'registry-'))
  mkdirSync(join(dir, 'rules/registry'), { recursive: true })
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text)
  return dir
}

test('checkoutMatchesFixture', () => {
  const fixture = readFileSync(join(import.meta.dirname, 'fixtures/registry.yaml'), 'utf8')
  expect(REGISTRY).toEqual(Entry.array().parse(parse(fixture)))
})

test('D4 a line carries its seed day as added', () => {
  const dir = root({ 'rules/registry/00-b.yaml': '- name: b\n' })
  for (const args of [['init'], ['config', 'user.name', 'cf'], ['config', 'user.email', 'cf@example.com'], ['config', 'commit.gpgsign', 'false'],
    ['add', '.'], ['commit', '-m', 'bare']]) git(dir, args)
  expect(mechanisms(dir)).toStrictEqual([{ name: 'b', added: undefined }])
  expect(mechanisms(dir, 'HEAD')).toStrictEqual([{ name: 'b', added: undefined }])
  writeFileSync(join(dir, 'rules.seed.sql'), "  ('rules/registry/00-b.yaml', 'card', 'rules/registry/00-b.yaml', 'h', '2026-10-23'),\n")
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'seed'])
  expect(mechanisms(dir)).toEqual([{ name: 'b', added: '2026-10-23' }])
  expect(mechanisms(dir, 'HEAD')).toEqual([{ name: 'b', added: '2026-10-23' }])
})

test('checkoutJoinsToFixture', () => {
  const repo = join(import.meta.dirname, '../..')
  const joined = registered(repo).map((path) => readFileSync(join(repo, path), 'utf8')).join('')
  expect(joined).toBe(readFileSync(join(import.meta.dirname, 'fixtures/registry.yaml'), 'utf8'))
})

test('registryFileIgnored', () => {
  const dir = root({
    'rules/registry.yaml': '- name: a\n',
    'rules/registry/01-c.yaml': '- name: c\n',
    'rules/registry/00-b.yaml': '- name: b\n',
    'rules/registry/notes.md': '- name: d\n',
  })
  expect(registered(dir)).toEqual(['rules/registry/00-b.yaml', 'rules/registry/01-c.yaml'])
  expect(mechanisms(dir).map((e) => e.name)).toEqual(['b', 'c'])
})

test('folderAlone', () => {
  expect(registered(root({ 'rules/registry/00-b.yaml': '- name: b\n' }))).toEqual(['rules/registry/00-b.yaml'])
})

test('badEntryThrows', () => {
  expect(() => mechanisms(root({ 'rules/registry/00-b.yaml': '- name: b\n  gap: 2w\n' }))).toThrow()
})

test('a name registered twice throws naming both files', () => {
  expect(() => registry(root({ 'rules/registry/00-a.yaml': '- name: x\n', 'rules/registry/01-b.yaml': '- name: x\n' })))
    .toThrow(/rules\/registry\/00-a\.yaml and rules\/registry\/01-b\.yaml/)
})

test('one evidence registered twice throws', () => {
  const line = (name: string, where: string): string => `- name: ${name}\n  table: runs\n  column: at\n  where: ${where}\n`
  const dir = root({ 'rules/registry/00-a.yaml': `- name: p\n- name: q\n${line('a', "seat = 'x'")}${line('b', "seat = 'y'")}` })
  expect(registry(dir).length).toBe(1)
  writeFileSync(join(dir, 'rules/registry/01-b.yaml'), line('c', '"seat  =   \'x\'"'))
  expect(() => registry(dir)).toThrow(/00-a\.yaml and rules\/registry\/01-b\.yaml both register runs\.at WHERE seat = 'x'/)
})

test('the checkout registry loads', () => {
  expect(() => registry(join(import.meta.dirname, '../..'))).not.toThrow()
})

test('fixerEventFresh', () => {
  const d = live()
  act(d, '2026-10-02 10:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([])
})

test('fixerEventStale', () => {
  const d = live()
  act(d, '2026-09-30 10:00:00')
  asked(d, '2026-10-01 09:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([{ name: 'fixer', state: 'stale', detail: 'newest events.at is 2026-09-30 10:00:00, older than 2d',
    newest: '2026-09-30 10:00:00' }])
})

test('otherActorSilent', () => {
  const d = live()
  act(d, '2026-10-02 10:00:00', 'director')
  asked(d, '2026-10-01 09:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([{ name: 'fixer', state: 'silent', detail: "no row in events WHERE actor = 'fixer'" }])
})

test('fixerRunSilent', () => {
  const d = live()
  addRule(d, { id: 'fixer', kind: 'card', path: 'seats/fixer.md', content_hash: 'a'.repeat(64), loaded_at: '2026-10-01' })
  addRun(d,{ plan: 1, step: 2, seat: 'fixer', rule_hash: 'a'.repeat(64), provider: 'claude-agent-sdk', model: 'opus', effort: 'high',
    input_tokens: 0, cache_write_tokens: null, cache_write_1h_tokens: null, cache_read_tokens: 0, output_tokens: 0, seconds: 1, exit: 0,
    at: '2026-10-02 10:00:00', transcript_path: 'x.transcript.jsonl', cost_usd: null })
  asked(d, '2026-10-01 09:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([{ name: 'fixer', state: 'silent', detail: "no row in events WHERE actor = 'fixer'" }])
})

test('an idle fixer with no fix move raises nothing', () => {
  const d = live()
  act(d, '2026-09-30 10:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([])
})

test('a fix move under 2d old raises nothing', () => {
  const d = live()
  act(d, '2026-09-30 10:00:00')
  asked(d, '2026-10-02 10:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([])
})

test('a fix move the fixer answered raises nothing', () => {
  const d = live()
  asked(d, '2026-10-01 08:00:00')
  act(d, '2026-10-01 09:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([])
})

test('a repeat or pre-live ask_coo is no pending fix move', () => {
  const d = live()
  act(d, '2026-09-29 10:00:00')
  asked(d, '2026-10-01 09:00:00', 'repeat: x')
  expect(drift(d, FIXER, NOW)).toEqual([])
  asked(d, '2026-09-30 11:00:00')
  expect(drift(d, FIXER, NOW)).toEqual([])
})

test('designOnMainSeen D5', () => {
  const onMain = REGISTRY.filter((e) => e.name === 'design_on_main')
  const d = db()
  const review = (message: string): void => {
    logged(d, { plan: 1, kind: 'review', actor: 'design', outcome: 'pass', message, pointer: null, run: null }, '2026-10-02 10:00:00')
  }
  review('design pass')
  expect(drift(d, onMain, NOW)).toEqual([])
  review('design pass; already on main: x')
  expect(drift(d, onMain, NOW)).toMatchObject([{ name: 'design_on_main', state: 'seen', newest: '2026-10-02 10:00:00' }])
})

test('baseRecutSeen D4', () => {
  const entry = REGISTRY.filter((e) => e.name === 'base_recut')
  const d = db()
  expect(drift(d, entry, NOW)).toEqual([])
  logged(d, { plan: 1, kind: 'base_recut', actor: 'workspace', outcome: 'pass', message: 'm', pointer: null, run: null }, '2026-10-02 10:00:00')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'base_recut', state: 'seen', newest: '2026-10-02 10:00:00' }])
})

test('directorDesignWaiveSeen D5', () => {
  const entry = REGISTRY.filter((e) => e.name === 'director_design_waive')
  const d = db()
  putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'pr_path', state: 'queued', queued_at: '2026-10-01', step: 4, retries: 0,
    lane: 'machine', seat: 'typescript_specialist', origin: 'https://github.com/a/b/issues/2' })
  const at = '2026-10-02 10:00:00'
  const log = (plan: number, kind: string, outcome: 'pass' | 'refuse', message: string): void => {
    logged(d, { plan, kind, actor: kind, outcome, message, pointer: null, run: null }, at)
  }
  log(1, 'review', 'refuse', 'design: no screen served')
  expect(drift(d, entry, NOW)).toEqual([])
  log(2, 'director', 'pass', 'waive: x')
  log(1, 'review', 'refuse', 'design: no screen served')
  expect(drift(d, entry, NOW)).toEqual([])
  log(1, 'director', 'pass', 'waive: x')
  log(1, 'review', 'refuse', 'design: no screen served')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'director_design_waive', state: 'seen', newest: at }])
})

test('a waive after review passes with no build after it is seen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'waive_resumes_stop')
  const pass: Verdict = { outcome: 'pass', subject_digest: 'a'.repeat(64), spans: [], origin_kind: null, origin_ref: null, message: 'm', defect_class: null }
  const waived = (reviewed: string, built: string | null, senior = 'b'): Db => {
    const d = db()
    addRule(d, { id: 'typescript_specialist', kind: 'card', path: 'rules/roster.yaml', content_hash: '0'.repeat(64), loaded_at: '2026-09-22' })
    for (const [step, gate, kind, tree] of [[4, 'review', 'review', 'b'], [5, 'senior_review', 'senior', senior]] as const) {
      const id = addReview(d, gate, step, 1, pass, 0, 0, tree.repeat(40))
      logged(d, { plan: 1, kind, actor: kind, outcome: 'pass', message: 'm', pointer: `verdicts:${String(id)}`, run: null }, reviewed)
    }
    logged(d, { plan: 1, kind: 'director', actor: 'director', outcome: 'pass', message: 'waive: x', pointer: null, run: null }, '2026-10-02 10:00:00')
    if (built !== null) runAt(d, 1, 2, 'typescript_specialist', built)
    return d
  }
  const seen = [{ name: 'waive_resumes_stop', state: 'seen', newest: '2026-10-02 10:00:00' }]
  expect(drift(waived('2026-10-02 09:00:00', null), entry, NOW)).toMatchObject(seen)
  expect(drift(waived('2026-10-02 09:00:00', '2026-10-02 11:00:00'), entry, NOW)).toEqual([])
  expect(drift(waived('2026-10-02 09:00:00', '2026-10-03 11:00:00'), entry, NOW)).toMatchObject(seen)
  expect(drift(waived('2026-10-02 12:00:00', null), entry, NOW)).toEqual([])
  expect(drift(waived('2026-10-02 09:00:00', null, 'c'), entry, NOW)).toEqual([])
})

test('directorToFixerSeen D7', () => {
  const entry = REGISTRY.filter((e) => e.name === 'director_to_fixer')
  const at = '2026-10-02 10:00:00'
  const told = (d: Db, message = 'rule did not apply, x', plan: number | null = 1): void => {
    logged(d, { plan, kind: 'director', actor: 'director', outcome: 'needs_coo', message, pointer: null, run: null }, at)
  }
  const found = db()
  told(found, 'finding 191: director_to_fixer is seen, x', null)
  expect(drift(found, entry, NOW)).toEqual([])
  const meant = db()
  told(meant, 'return: refused by the fence, the plan stopped at its build cap')
  told(meant, 'ask_coo: director answered this plan twice today')
  expect(drift(meant, entry, NOW)).toEqual([])
  const bare = db()
  told(bare)
  expect(drift(bare, entry, NOW)).toMatchObject([{ name: 'director_to_fixer', state: 'seen', newest: at }])
  const handed = db()
  decided(handed, { plan: 1, step: 0, wait_reason: 'blocked_on_ceo', verb: 'ask_coo', why: 'x', evidence: null, tokens: 0 }, '2026-10-02 09:30:00')
  told(handed)
  expect(drift(handed, entry, NOW)).toEqual([])
})

test('a coo hand step hold is not a director_to_fixer', () => {
  const entry = REGISTRY.filter((e) => e.name === 'director_to_fixer')
  const at = '2026-10-02 10:00:00'
  const told = (d: Db, message: string): void => {
    logged(d, { plan: 1, kind: 'director', actor: 'director', outcome: 'needs_coo', message, pointer: null, run: null }, at)
  }
  const d = db()
  told(d, 'ask_ceo held for coo: x')
  expect(drift(d, entry, NOW)).toEqual([])
  told(d, 'ask_ceo: no readable answer')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'director_to_fixer', state: 'seen', newest: at }])
})

test('directorCloseUnbuiltSeen D4', () => {
  const entry = REGISTRY.filter((e) => e.name === 'director_close_unbuilt')
  const d = db()
  d.exec("UPDATE plans SET origin = 'https://github.com/caliperforge/caliperforge/issues/1' WHERE id = 1")
  putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'pr_path', state: 'queued', queued_at: '2026-10-01', step: 4, retries: 0,
    lane: 'machine', seat: 'typescript_specialist', origin: 'https://github.com/acme/kit/issues/706' })
  const log = (plan: number, kind: string, outcome: 'needs_coo' | 'refuse', message: string, at: string): void => {
    logged(d, { plan, kind, actor: 'director', outcome, message, pointer: null, run: null }, at)
  }
  log(1, 'director', 'needs_coo', 'close did not apply, x', '2026-10-02 09:00:00')
  expect(drift(d, entry, NOW)).toEqual([])
  log(1, 'close', 'refuse', 'the work is on main', '2026-10-02 10:00:00')
  log(2, 'director', 'needs_coo', 'close did not apply, x', '2026-10-02 11:00:00')
  expect(drift(d, entry, NOW)).toEqual([])
  log(1, 'director', 'needs_coo', 'close did not apply, x', '2026-10-02 12:00:00')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'director_close_unbuilt', state: 'seen', newest: '2026-10-02 12:00:00' }])
})

test('forkReadyCiStale D5', () => {
  const entry = REGISTRY.filter((e) => e.name === 'fork_ready_ci')
  const d = db()
  const ready = (message: string, at: string): void => {
    logged(d, { plan: 1, kind: 'ready', actor: 'ready', outcome: 'pass', message, pointer: null, run: null }, at)
  }
  const fork = "ready: ok; caliperforge/pay ran no workflow at abc in 10 ticks; step 3's checks at abc stand as its CI"
  ready(fork, '2026-09-13 10:00:00')
  ready('ready: ok', '2026-10-02 10:00:00')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'fork_ready_ci', state: 'stale', newest: '2026-09-13 10:00:00' }])
  ready(fork, '2026-10-02 10:00:00')
  expect(drift(d, entry, NOW)).toEqual([])
})

test('a quiet week reports no waive_resumes_stop drift', () => {
  const entry = REGISTRY.filter((e) => e.name === 'waive_resumes_stop')
  expect(drift(db(), entry, NOW)).toEqual([])
  const d = db()
  const pass: Verdict = { outcome: 'pass', subject_digest: 'b'.repeat(64), spans: [], origin_kind: null, origin_ref: null, message: 'm', defect_class: null }
  for (const step of [4, 5]) {
    const pointer = `verdicts:${String(addReview(d, 'review', step, 1, pass, 0, 1, 'c'.repeat(40)))}`
    logged(d, { plan: 1, kind: 'review', actor: 'review', outcome: 'pass', message: 'm', pointer, run: null }, '2026-09-01 00:00:00')
  }
  logged(d, { plan: 1, kind: 'director', actor: 'director', outcome: 'pass', message: 'waive: x', pointer: null, run: null }, '2026-09-20 10:00:00')
  expect(drift(d, entry, NOW)).toEqual([])
})

test('aiStanceSeen D8', () => {
  const entry = REGISTRY.filter((e) => e.name === 'ai_stance')
  const w = world('warm', '2026-11-02')
  advance(w.db, planById(w.db, 1), 1)
  const now = new Date('2026-11-03T10:00:00Z')
  const measured = (message: string): void => {
    logged(w.db, { plan: 1, kind: 'measure', actor: 'measure', outcome: 'pass', message, pointer: null, run: null }, '2026-11-02 10:00:00')
  }
  measured('acme/widget#12 warm')
  expect(drift(w.db, entry, now)).toMatchObject([{ name: 'ai_stance', state: 'seen' }])
  measured('acme/widget#12 warm; ai stance: open — x')
  expect(drift(w.db, entry, now)).toEqual([])
})

test('a fix queued behind a settled-off lane must run', () => {
  const entry = REGISTRY.filter((e) => e.name === 'lane_fix_runs')
  const d = db()
  const pipe = planById(d, 1).pipe_id
  const origin = 'https://github.com/caliperforge/caliperforge/issues/90'
  enable(d, pipe, false)
  logged(d, { plan: 1, kind: 'pipe', actor: 'settle', outcome: 'escalate', message: 'lane off', pointer: null, run: null }, '2026-10-03 07:00:00')
  logged(d, { plan: 1, kind: 'director', actor: 'director', outcome: 'pass', message: 'file: fix', pointer: origin, run: null }, '2026-10-03 08:00:00')
  const fix = addPlan(d, { pipe_id: pipe, target_id: null, template: 'pr_path', state: 'queued', queued_at: '2026-10-03',
    lane: 'machine', seat: 'typescript_specialist', origin, step: 0 })
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'lane_fix_runs', state: 'silent' }])
  addRule(d, { id: 'typescript_specialist', kind: 'card', path: 'rules/roster.yaml', content_hash: '0'.repeat(64), loaded_at: '2026-09-22' })
  runAt(d, fix, 0, 'typescript_specialist', '2026-10-03 09:30:00')
  expect(drift(d, entry, NOW)).toEqual([])
})

test('filedCoveredSeen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'filed_covered')
  expect(entry).toMatchObject([{ name: 'filed_covered', gap: '7d', expected: 0 }])
  const closed = (reason: string | null, verdict = 'filed'): Drifted[] => {
    const d = db()
    d.exec(`INSERT INTO tickets (repo, number, title, lane, state_reason) VALUES ('a/b', 5, 't', 'machine', ${reason === null ? 'NULL' : `'${reason}'`})`)
    logged(d, { plan: 1, kind: 'covered', actor: 'ticketed', outcome: 'pass', message: `compared "t" with 0 open, 0 landed, 0 registry lines: ${verdict}`,
      pointer: 'https://github.com/a/b/issues/5', run: null }, '2026-10-02 10:00:00')
    return drift(d, entry, NOW)
  }
  for (const reason of ['DUPLICATE', 'NOT_PLANNED']) {
    expect(closed(reason)).toMatchObject([{ name: 'filed_covered', state: 'seen', newest: '2026-10-02 10:00:00' }])
  }
  expect(closed('COMPLETED')).toEqual([])
  expect(closed(null)).toEqual([])
  expect(closed('DUPLICATE', 'landed as abc')).toEqual([])
  expect(closed('DUPLICATE', 'covered by #4')).toEqual([])
})

test('a measure hold on a completed After close is seen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'after_split_parent_met')
  const held = (reason: string): Drifted[] => {
    const d = db()
    d.exec(`INSERT INTO tickets (repo, number, title, lane, closed_at, state_reason) VALUES ('a/b', 5, 't', 'machine', '2026-10-02', '${reason}')`)
    logged(d, { plan: 1, kind: 'measure', actor: 'measure', outcome: 'pass', message: '#5 closed without plan 9 landing', pointer: null, run: null }, '2026-10-02 10:00:00')
    return drift(d, entry, NOW)
  }
  expect(held('COMPLETED')).toMatchObject([{ name: 'after_split_parent_met', state: 'seen', newest: '2026-10-02 10:00:00' }])
  expect(held('NOT_PLANNED')).toEqual([])
})

test('a commit-message refusal at step 8 is seen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'signoff_commit_message')
  const d = db()
  const push = (message: string): void => {
    logged(d, { plan: 1, kind: 'push', actor: 'push', outcome: 'refuse', message, pointer: null, run: null }, '2026-10-02 10:00:00')
  }
  push('no ceo approval row for widget-12-a1 at abc')
  expect(drift(d, entry, NOW)).toEqual([])
  push('commit message: "a #1." goes out as "a.": rewrite the line without the number')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'signoff_commit_message', state: 'seen', newest: '2026-10-02 10:00:00' }])
})

test('a round-message fallback is seen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'signoff_round_message')
  const d = db()
  expect(drift(d, entry, NOW)).toEqual([])
  logged(d, { plan: 1, kind: 'push.message_fallback', actor: 'push', outcome: 'pass', message: 'no done G or R row in step-2.handback.md', pointer: null, run: null },
    '2026-10-02 10:00:00')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'signoff_round_message', state: 'seen', newest: '2026-10-02 10:00:00' }])
})

test('openFindingsAtSignoffSeen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'open_findings_at_signoff')
  expect(entry).toMatchObject([{ name: 'open_findings_at_signoff', gap: '7d', expected: 0 }])
  for (const kind of ['open_findings', 'skipped_tests']) {
    const d = db()
    const log = (logging: string): void => {
      logged(d, { plan: 1, kind: logging, actor: 'signoff', outcome: 'refuse', message: 'B1', pointer: null, run: null }, '2026-10-02 10:00:00')
    }
    log('card_facts')
    expect(drift(d, entry, NOW)).toEqual([])
    log(kind)
    expect(drift(d, entry, NOW)).toMatchObject([{ name: 'open_findings_at_signoff', state: 'seen', newest: '2026-10-02 10:00:00' }])
  }
})

test('a held pr_path measure part is seen; a fire one not', () => {
  const entry = REGISTRY.filter((e) => e.name === 'split_measure_only')
  const held = (template: 'pr_path' | 'fire', body = '**What:** w\n**Measure:** runs a day\n\nPart b of #1'): Drifted[] => {
    const d = db()
    putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template, state: 'blocked_on_ceo', queued_at: '2026-10-02 10:00:00',
      step: 1, retries: 0, lane: 'machine', seat: 'typescript_specialist', origin: 'https://github.com/a/b/issues/2' })
    addPart(d, { parent: 1, n: 0, url: 'https://github.com/a/b/issues/2', title: 't', body, plan: 2 })
    return drift(d, entry, NOW)
  }
  expect(held('pr_path')).toMatchObject([{ name: 'split_measure_only', state: 'seen', newest: '2026-10-02 10:00:00' }])
  expect(held('fire')).toEqual([])
  expect(held('pr_path', '**What:** w\n\n## Parent ticket\n\n**Measure:** the parent counts')).toEqual([])
})

test('a repeat hold with no refusal after the landing is seen', () => {
  const entry = REGISTRY.filter((e) => e.name === 'refiling_after_landing')
  const d = db()
  const origin = 'https://github.com/a/b/issues/5'
  const ticket = addPlan(d, { pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'pr_path', state: 'done', queued_at: '2026-10-01',
    lane: 'machine', seat: 'typescript_specialist', origin, step: 0 })
  logged(d, { plan: ticket, kind: 'push', actor: 'push', outcome: 'pass', message: 'pushed', pointer: null, run: null }, '2026-10-02 08:00:00')
  refusalAt(d, 1, 0, '2026-10-02 07:00:00')
  logged(d, { plan: 1, kind: 'covered', actor: 'refiling', outcome: 'refuse', message: 'repeat: x', pointer: origin, run: null }, '2026-10-02 10:00:00')
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'refiling_after_landing', state: 'seen', newest: '2026-10-02 10:00:00' }])
  refusalAt(d, 1, 0, '2026-10-02 09:00:00')
  expect(drift(d, entry, NOW)).toEqual([])
})

test('catchupRangeClearsSilent D4', () => {
  const d = db()
  const catchup = REGISTRY.filter((e) => e.name === 'writer_catchup')
  putPlan(d, { id: 2, pipe_id: planById(d, 1).pipe_id, target_id: null, template: 'fire', state: 'queued', queued_at: '2026-10-01', step: 0, retries: 0 })
  d.exec("UPDATE plans SET template = 'comms' WHERE id = 2")
  briefed(d, 2, { title: 'catchup 2026-09-26 2026-10-02', what: null, why: null, ends: null })
  const post = (id: number, work: string): void => {
    d.exec(`INSERT INTO desk_posts (id, kind, dest, status, title, dek, body, sources, checks, work_date, written_date, proof_at)
      VALUES (${String(id)}, 'catchup', 'site', 'proof', 't', 'd', 'b', '[]', '[]', '${work}', '2026-10-02', datetime('now'))`)
  }
  post(3_000_002, '2026-09-26')
  expect(drift(d, catchup, NOW)).toMatchObject([{ name: 'writer_catchup', state: 'silent' }])
  post(4_000_002, '2026-09-27–2026-10-02')
  expect(drift(d, catchup, NOW)).toEqual([])
})
