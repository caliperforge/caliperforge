import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { compact } from '../cleanup.ts'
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

test('a fresh store has compaction on and the registry line parses', () => {
  expect(setting(fresh(join(repo, 'schema')), 'measure.compact')).toBe('1')
  const yaml = readFileSync(join(repo, 'rules/registry/120-measure_compact.yaml'), 'utf8')
  expect(Entry.array().parse(parse(yaml)).map((e) => e.name)).toEqual(['measure_compact'])
})
