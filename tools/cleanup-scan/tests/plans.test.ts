import Database from 'better-sqlite3'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { record } from '../record.ts'

const RUN = join(import.meta.dirname, '..', 'run.ts')

const run = (...args: string[]) => spawnSync(process.execPath, [RUN, ...args], { encoding: 'utf8' })

const STATEMENTS = [
  'SELECT note FROM big WHERE note = ?',
  'SELECT o.note FROM big o WHERE o.note = ?',
  'SELECT note FROM big WHERE id = ?',
  'SELECT note FROM small WHERE note = ?',
  'UPDATE big SET note = ? WHERE id = ?',
  'UPDATE big SET note = @note\n  WHERE id = @id AND note IS NOT @note',
  'SELECT * FROM missing',
]

function fixture(): { dir: string; db: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-plans-'))
  const db = join(dir, 'cf.db')
  const built = new Database(db)
  built.exec(`CREATE TABLE big (id INTEGER PRIMARY KEY, note TEXT);
CREATE TABLE small (id INTEGER PRIMARY KEY, note TEXT);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001) INSERT INTO big (id, note) SELECT i, 'note ' || i FROM n;
INSERT INTO small (note) VALUES ('a'), ('b'), ('c');`)
  built.close()
  const log = join(dir, 'prepared.log')
  writeFileSync(log, STATEMENTS.map((s) => `${JSON.stringify(s)}\n`).join(''))
  return { dir, db, log }
}

test('scans of big tables and unguarded updates are listed', () => {
  const { db, log } = fixture()
  const before = readFileSync(db)
  const ran = run('--plans', db, log)
  expect(ran.status).toBe(0)
  const rows = ran.stdout.replace(/\t\d+\.\d ms\t/g, '\tms\t').split('\n')
  expect(rows.slice(0, 2).sort()).toEqual([
    'scan\tbig\t1001 rows\tms\tSELECT note FROM big WHERE note = ?',
    'scan\tbig\t1001 rows\tms\tSELECT o.note FROM big o WHERE o.note = ?',
  ])
  expect(rows.slice(2)).toEqual(['update\tbig\t1001 rows\tms\tUPDATE big SET note = ? WHERE id = ?', '3 listed, 1 skipped', ''])
  expect(readFileSync(db).equals(before)).toBe(true)
})

test('a missing database exits 1 naming the path', () => {
  const { dir, log } = fixture()
  const ran = run('--plans', join(dir, 'gone.db'), log)
  expect(ran.status).toBe(1)
  expect(ran.stderr).toContain(join(dir, 'gone.db'))
})

test('record logs each prepared statement until undone', () => {
  const log = join(fixture().dir, 'record.log')
  const undo = record(log)
  const memory = new Database(':memory:')
  memory.prepare('SELECT 1')
  undo()
  memory.prepare('SELECT 2')
  memory.close()
  expect(readFileSync(log, 'utf8')).toBe('"SELECT 1"\n')
})
