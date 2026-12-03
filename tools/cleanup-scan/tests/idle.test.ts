import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, test } from 'vitest'
import { reader } from '../../../store/metrics.ts'
import { idle } from '../idle.ts'

const RUN = join(import.meta.dirname, '..', 'run.ts')

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

const OLD = ago(40).slice(0, 10)

function fixture(): { root: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), 'cleanup-idle-'))
  for (const seat of ['a', 'b', 'c']) {
    mkdirSync(join(root, 'seats', seat), { recursive: true })
    writeFileSync(join(root, 'seats', seat, 'prompt.md'), '')
  }
  mkdirSync(join(root, 'seats', 'modes'))
  mkdirSync(join(root, 'rules'))
  writeFileSync(join(root, 'rules', 'rails.yaml'), 'ceilings:\n  function_lines: 40\n  nesting: 3\nrails:\n  - fresh-rail\n  - old-rail\n')
  const path = join(root, 'cf.db')
  const db = new Database(path)
  db.exec(`CREATE TABLE runs (seat TEXT, at TEXT);
    CREATE TABLE verdicts (rail_id TEXT, plan INTEGER);
    CREATE TABLE refusals (note TEXT, at TEXT);
    CREATE TABLE events (plan INTEGER, at TEXT);
    CREATE TABLE dated (made_at TEXT, sent_at TEXT);
    CREATE TABLE bare (id INTEGER);
    INSERT INTO runs VALUES ('a', '${ago(10)}'), ('b', '${ago(40).replace('T', ' ').slice(0, 19)}');
    INSERT INTO verdicts VALUES ('old-rail', 7);
    INSERT INTO refusals VALUES ('round 2 fresh-rail: boom', '${ago(5)}');
    INSERT INTO events VALUES (7, '${ago(50)}'), (7, '${ago(40)}');
    INSERT INTO dated VALUES ('${ago(40)}', '${ago(50)}'), (NULL, '${ago(45)}');
    INSERT INTO bare VALUES (1);`)
  db.close()
  return { root, path }
}

const { root, path } = fixture()

const ROWS = idle(root, reader(path))

const of = (kind: string, name: string) => ROWS.filter((r) => r.kind === kind && r.name === name)

test('a seat run 10 days ago is kept, one run 40 days ago listed', () => {
  expect(of('seat', 'a')).toEqual([])
  expect(of('seat', 'b')).toEqual([{ kind: 'seat', name: 'b', last: OLD, count: '1 runs' }])
})

test('a seat with no run is never; a promptless folder is no seat', () => {
  expect(of('seat', 'c')).toEqual([{ kind: 'seat', name: 'c', last: 'never', count: '0 runs' }])
  expect(of('seat', 'modes')).toEqual([])
})

test('a rail is dated by its refusal notes and its plans events', () => {
  expect(of('rail', 'fresh-rail')).toEqual([])
  expect(of('rail', 'old-rail')).toEqual([{ kind: 'rail', name: 'old-rail', last: OLD, count: '1 verdicts, 0 refusals' }])
})

test('a table is dated by its newest *_at; undated ones skipped', () => {
  expect(of('table', 'dated')).toEqual([{ kind: 'table', name: 'dated', last: OLD, count: '2 rows' }])
  expect([...of('table', 'bare'), ...of('table', 'verdicts'), ...of('table', 'runs'), ...of('table', 'refusals')]).toEqual([])
})

test('run --db prints one row per idle name and the count', () => {
  const ran = spawnSync(process.execPath, [RUN, root, '--db', path], { encoding: 'utf8' })
  expect(ran.status).toBe(0)
  expect(ran.stdout).toBe([
    `rail\told-rail\t${OLD}\t1 verdicts, 0 refusals`,
    `seat\tb\t${OLD}\t1 runs`,
    'seat\tc\tnever\t0 runs',
    `table\tdated\t${OLD}\t2 rows`,
    `table\tevents\t${OLD}\t2 rows`,
    '5 idle',
    '',
  ].join('\n'))
})

test('a missing --db path exits 1 with stderr and no stdout', () => {
  const ran = spawnSync(process.execPath, [RUN, root, '--db', join(root, 'missing.db')], { encoding: 'utf8' })
  expect(ran.status).toBe(1)
  expect(ran.stderr).not.toBe('')
  expect(ran.stdout).toBe('')
})
