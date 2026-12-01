import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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
import { compact, prune } from '../cleanup.ts'
import { Entry } from '../drift.ts'

const repo = join(import.meta.dirname, '../..')
const LOG = 'x'.repeat(1024)

function measured(states: PlanRow['state'][]): { db: Db; root: string } {
  const home = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', home)
  const db = fresh(join(repo, 'schema'))
  const root = join(home, 'cf_work/measure')
  states.forEach((state, i) => {
    const id = i + 2
    putPlan(db, { id, pipe_id: Number(pipeNamed(db, 'research')?.id), target_id: null, template: 'research', state, queued_at: '2026-11-30', step: 1, retries: 0 })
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
  expect([setting(db, 'measure.compact'), setting(db, 'backup.prune')]).toEqual(['1', '1'])
  for (const [file, name] of [['120-measure_compact.yaml', 'measure_compact'], ['121-backup_prune.yaml', 'backup_prune']] as const) {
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
