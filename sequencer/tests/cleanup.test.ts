import { existsSync, lutimesSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import { expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { setting } from '../../store/drift.ts'
import { ofKind } from '../../store/events.ts'
import type { Db } from '../../store/index.ts'
import { set } from '../../store/lanes.ts'
import { pipeNamed, putPlan, type PlanRow } from '../../store/plans.ts'
import { compact, prune, scratch } from '../cleanup.ts'
import { Entry } from '../drift.ts'
import { put } from '../workspace.ts'

const repo = join(import.meta.dirname, '../..')
const LOG = 'x'.repeat(1024)

function measured(states: PlanRow['state'][]): { db: Db; root: string } {
  const home = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', home)
  const db = fresh(join(repo, 'schema'))
  const root = join(home, 'cf_work/measure')
  states.forEach((state, i) => {
    const id = i + 2
    putPlan(db, { id, pipe_id: Number(pipeNamed(db, 'fire')?.id), target_id: null, template: 'fire', state, queued_at: '2026-11-30', step: 1, retries: 0 })
    clone(join(root, String(id)))
  })
  return { db, root }
}

function clone(dir: string): void {
  const files: Record<string, string | Buffer> = {
    'out/job.log': LOG, 'out/job.exit': '0', 'out/big.bin': Buffer.alloc(6 * 1024 * 1024),
    'node_modules/pkg/index.js': 'x', '.git/HEAD': 'ref', 'sub/.git': 'gitdir: ../.git', 'target/deep/small.rs': 'fn main() {}',
  }
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
}

function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
}

test('a done or refused clone keeps small files and loses bulk', () => {
  const { db, root } = measured(['done', 'refused'])
  expect(compact(db)).toEqual([2, 3])
  for (const id of ['2', '3']) {
    const dir = join(root, id)
    expect(tree(dir)).toEqual(['out', 'out/job.exit', 'out/job.log', 'sub', 'target', 'target/deep', 'target/deep/small.rs'])
    expect(readFileSync(join(dir, 'out/job.log'), 'utf8')).toBe(LOG)
  }
})

test('an open plan\'s clone is left exactly as it was', () => {
  const { db, root } = measured(['queued', 'running', 'blocked_on_ceo', 'halted'])
  const before = ['2', '3', '4', '5'].map((id) => tree(join(root, id)))
  expect(compact(db)).toEqual([])
  expect(['2', '3', '4', '5'].map((id) => tree(join(root, id)))).toEqual(before)
})

test('switched off, compact changes nothing and logs nothing', () => {
  const { db, root } = measured(['done'])
  set(db, 'measure.compact', '0', 'ceo', '2026-11-30')
  expect(compact(db)).toEqual([])
  expect(existsSync(join(root, '2/out/big.bin'))).toBe(true)
  expect(ofKind(db, 'compact')).toEqual([])
})

test('a symlink out of the clone is not followed', () => {
  const { db, root } = measured(['done'])
  const outside = mkdtempSync(join(tmpdir(), 'cf-outside-'))
  writeFileSync(join(outside, 'big.bin'), Buffer.alloc(6 * 1024 * 1024))
  mkdirSync(join(outside, 'node_modules'))
  symlinkSync(outside, join(root, '2/linked'))
  compact(db)
  expect(tree(outside)).toEqual(['big.bin', 'node_modules'])
  expect(existsSync(join(root, '2/linked'))).toBe(true)
})

test('one event per changed clone; a second pass changes nothing', () => {
  const { db, root } = measured(['done', 'queued'])
  clone(join(root, 'scratch'))
  clone(join(root, '99'))
  expect(compact(db)).toEqual([2])
  expect(ofKind(db, 'compact')).toEqual([{ plan: 2, kind: 'compact', actor: 'tick', outcome: 'pass',
    message: `compacted ${join(root, '2')}: 4 paths removed` }])
  expect(compact(db)).toEqual([])
  expect(ofKind(db, 'compact')).toHaveLength(1)
  expect(existsSync(join(root, 'scratch/out/big.bin')) && existsSync(join(root, '99/out/big.bin'))).toBe(true)
})

test('a fresh store has cleanup on and its registry lines parse', () => {
  const db = fresh(join(repo, 'schema'))
  expect([setting(db, 'measure.compact'), setting(db, 'backup.prune'), setting(db, 'scratch.prune')]).toEqual(['1', '1', '1'])
  for (const [file, name] of [['121-backup_prune.yaml', 'backup_prune'], ['124-scratch_prune.yaml', 'scratch_prune']] as const) {
    const yaml = readFileSync(join(repo, 'rules/registry', file), 'utf8')
    expect(Entry.array().parse(parse(yaml)).map((e) => e.name)).toEqual([name])
  }
})

const NOW = new Date('2026-11-30T12:00:00Z')

function aged(dir: string, name: string, days: number): void {
  writeFileSync(join(dir, name), 'x')
  const at = new Date(NOW.getTime() - days * 86_400_000)
  utimesSync(join(dir, name), at, at)
}

function backups(days: number[]): { db: Db; root: string; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'cf-root-'))
  const dir = join(root, '.cf')
  mkdirSync(dir)
  for (const d of days) aged(dir, `cf.db.bak-${String(d)}`, d)
  return { db: fresh(join(repo, 'schema')), root, dir }
}

test('the newest 5 backups stay even when all are old', () => {
  const { db, root, dir } = backups([20, 21, 22, 23, 24, 25, 26])
  expect(prune(db, root, NOW).sort()).toEqual(['cf.db.bak-25', 'cf.db.bak-26'])
  expect(readdirSync(dir).sort()).toEqual(['cf.db.bak-20', 'cf.db.bak-21', 'cf.db.bak-22', 'cf.db.bak-23', 'cf.db.bak-24'])
})

test('beyond the newest 5, only backups past 14 days go', () => {
  const { db, root, dir } = backups([1, 2, 3, 4, 5, 10, 20, 30])
  expect(prune(db, root, NOW).sort()).toEqual(['cf.db.bak-20', 'cf.db.bak-30'])
  expect(readdirSync(dir)).toContain('cf.db.bak-10')
  expect(ofKind(db, 'backup_prune')).toEqual([{ plan: null, kind: 'backup_prune', actor: 'tick', outcome: 'pass',
    message: `pruned 2 cf.db backups from ${dir}` }])
})

test('a second prune the same day does nothing; the next day runs', () => {
  const { db, root, dir } = backups([1, 2, 3, 4, 5, 20])
  expect(prune(db, root, NOW)).toEqual(['cf.db.bak-20'])
  aged(dir, 'cf.db.bak-30', 30)
  expect(prune(db, root, new Date('2026-11-30T23:00:00Z'))).toEqual([])
  expect(readdirSync(dir)).toContain('cf.db.bak-30')
  expect(ofKind(db, 'backup_prune')).toHaveLength(1)
  expect(prune(db, root, new Date('2026-12-01T00:30:00Z'))).toEqual(['cf.db.bak-30'])
})

test('switched off, prune deletes nothing and logs nothing', () => {
  const { db, root, dir } = backups([1, 2, 3, 4, 5, 20, 30])
  set(db, 'backup.prune', '0', 'ceo', '2026-11-30')
  expect(prune(db, root, NOW)).toEqual([])
  expect(readdirSync(dir)).toHaveLength(7)
  expect(ofKind(db, 'backup_prune')).toEqual([])
})

test('files that are not cf.db backups are never pruned', () => {
  const { db, root, dir } = backups([1, 2, 3, 4, 5])
  for (const name of ['cf.db', 'cf.db-wal', 'tick.log']) aged(dir, name, 60)
  expect(prune(db, root, NOW)).toEqual([])
  expect(readdirSync(dir)).toEqual(expect.arrayContaining(['cf.db', 'cf.db-wal', 'tick.log']))
})

function scratched(): { db: Db; root: string; work: string } {
  const home = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', home)
  const root = mkdtempSync(join(tmpdir(), 'cf-root-'))
  writeFileSync(join(root, 'cf.db'), '')
  mkdirSync(join(home, 'cf_work'))
  return { db: fresh(join(repo, 'schema')), root, work: join(home, 'cf_work') }
}

function filled(dir: string, days: number, paths: string[]): void {
  for (const path of paths) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    aged(dir, path, days)
  }
}

function planned(db: Db, id: number, state: PlanRow['state']): void {
  putPlan(db, { id, pipe_id: Number(pipeNamed(db, 'fire')?.id), target_id: null, template: 'fire', state, queued_at: '2026-11-30', step: 1, retries: 0 })
}

test('a finished plan\'s stale out-<n> is removed and logged', () => {
  const { db, root, work } = scratched()
  planned(db, 2, 'done')
  filled(join(work, 'out-2'), 8, ['a.txt', 'deep/b.txt'])
  expect(scratch(db, root, NOW)).toEqual(['out-2'])
  expect(existsSync(join(work, 'out-2'))).toBe(false)
  expect(ofKind(db, 'scratch_prune')).toEqual([{ plan: null, kind: 'scratch_prune', actor: 'tick', outcome: 'pass',
    message: 'removed 1 folders, 2 bytes freed: out-2' }])
})

test('a done plan\'s out-<n> with a 2-day-old file is kept', () => {
  const { db, root, work } = scratched()
  planned(db, 2, 'done')
  filled(join(work, 'out-2'), 8, ['a.txt'])
  filled(join(work, 'out-2'), 2, ['deep/b.txt'])
  expect(scratch(db, root, NOW)).toEqual([])
  expect(tree(join(work, 'out-2'))).toEqual(['a.txt', 'deep', 'deep/b.txt'])
})

test('an open plan\'s out-<n> is kept; a done one\'s goes', () => {
  const { db, root, work } = scratched()
  for (const [i, state] of (['running', 'halted', 'queued', 'blocked_on_ceo', 'done'] as const).entries()) planned(db, i + 2, state)
  put(root, 6, 'ask.md', 'see ~/cf_work/finished')
  for (const id of [2, 3, 4, 5, 6]) filled(work, 8, [`out-${String(id)}/job.log`])
  for (const id of [2, 3, 4, 5]) filled(work, 8, [`measure/${String(id)}/node_modules/x.js`])
  filled(work, 8, ['finished/a.txt'])
  const before = tree(work)
  expect(scratch(db, root, NOW)).toEqual(['out-6'])
  expect(tree(work)).toEqual(before.filter((p) => !p.startsWith('out-6')))
})

test('a folder no plan made survives at any age', () => {
  const { db, root, work } = scratched()
  planned(db, 2, 'done')
  filled(work, 400, ['paydesk-run/a.txt', 'solana-cache/deep/b.txt'])
  filled(work, 8, ['pay-skills-desk/a.txt', 'measure/scratch/a.txt', 'out-99/job.log', 'out-2/job.log'])
  const before = tree(work)
  expect(scratch(db, root, NOW)).toEqual(['out-2'])
  expect(tree(work)).toEqual(before.filter((p) => !p.startsWith('out-2')))
  expect(ofKind(db, 'scratch_prune')[0]?.message).toBe('removed 1 folders, 1 bytes freed: out-2')
})

test('a stale measure clone of a done plan keeps only out files', () => {
  const { db, root, work } = scratched()
  planned(db, 2, 'done')
  filled(join(work, 'measure/2'), 8, ['out/job.log', 'out/job.exit', 'out/run/x', 'node_modules/pkg/index.js', '.git/HEAD',
    'target/deep/small.rs', 'sub/.git'])
  expect(scratch(db, root, NOW)).toEqual(['measure/2'])
  expect(tree(join(work, 'measure/2'))).toEqual(['out', 'out/job.exit', 'out/job.log'])
  expect(ofKind(db, 'scratch_prune')[0]?.message).toBe('removed 1 folders, 5 bytes freed: measure/2')
})

test('a symlink in a done plan\'s out-<n> goes, not followed', () => {
  const { db, root, work } = scratched()
  planned(db, 2, 'done')
  const solana = mkdtempSync(join(tmpdir(), 'cf-solana-'))
  writeFileSync(join(solana, 'agave.bin'), 'x')
  filled(join(work, 'out-2'), 8, ['a.txt'])
  symlinkSync(solana, join(work, 'out-2/solana'))
  const at = new Date(NOW.getTime() - 8 * 86_400_000)
  lutimesSync(join(work, 'out-2/solana'), at, at)
  expect(scratch(db, root, NOW)).toEqual(['out-2'])
  expect(tree(solana)).toEqual(['agave.bin'])
})

test('switched off, scratch removes nothing and logs nothing', () => {
  const { db, root, work } = scratched()
  set(db, 'scratch.prune', '0', 'ceo', '2026-11-30')
  planned(db, 2, 'done')
  filled(join(work, 'out-2'), 8, ['a.txt'])
  expect(scratch(db, root, NOW)).toEqual([])
  expect(existsSync(join(work, 'out-2/a.txt'))).toBe(true)
  expect(ofKind(db, 'scratch_prune')).toEqual([])
})

test('a second scratch the same day does nothing; next day runs', () => {
  const { db, root, work } = scratched()
  planned(db, 2, 'done')
  planned(db, 3, 'done')
  filled(join(work, 'out-2'), 8, ['a.txt'])
  expect(scratch(db, root, NOW)).toEqual(['out-2'])
  filled(join(work, 'out-3'), 8, ['a.txt'])
  expect(scratch(db, root, new Date('2026-11-30T23:00:00Z'))).toEqual([])
  expect(existsSync(join(work, 'out-3/a.txt'))).toBe(true)
  expect(ofKind(db, 'scratch_prune')).toHaveLength(1)
  expect(scratch(db, root, new Date('2026-12-01T00:30:00Z'))).toEqual(['out-3'])
  expect(ofKind(db, 'scratch_prune')).toHaveLength(2)
})

test('a root with no cf.db removes nothing and logs nothing', () => {
  const { db, root, work } = scratched()
  rmSync(join(root, 'cf.db'))
  planned(db, 2, 'done')
  filled(join(work, 'out-2'), 8, ['a.txt'])
  expect(scratch(db, root, NOW)).toEqual([])
  expect(existsSync(join(work, 'out-2/a.txt'))).toBe(true)
  expect(ofKind(db, 'scratch_prune')).toEqual([])
})
