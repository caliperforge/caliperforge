import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open, type Db } from '../../store/index.ts'
import { readingsSince, type HealthReading } from '../../store/readings.ts'
import { probe } from '../probe.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const HOLDER = `const db = require('better-sqlite3')(process.argv[1])
db.exec('BEGIN IMMEDIATE')
console.log('held')
setTimeout(() => db.exec('COMMIT'), Number(process.argv[2]))
setTimeout(() => db.close(), Number(process.argv[2]) + 1000)`

function made(): { path: string; store: Db } {
  const path = join(mkdtempSync(join(tmpdir(), 'cf-probe-')), 'cf.db')
  const db = open(path)
  db.exec('CREATE TABLE t (n INTEGER)')
  db.close()
  const store = open(':memory:')
  migrate(store, join(root, 'schema'))
  return { path, store }
}

function probed({ path, store } = made()): { path: string; rows: () => HealthReading[]; stop: () => Promise<void> } {
  let running = true
  const probing = probe(store, path, () => running)
  return { path, rows: () => readingsSince(store, 'write_lock_busy', ''), stop: async () => { running = false; await probing } }
}

async function held(path: string, ms: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', HOLDER, path, String(ms)], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  await once(child.stdout, 'data')
  return child
}

it('records a 1.5 s hold with its seconds and holder pid', async () => {
  const db = made()
  const child = await held(db.path, 1500)
  const p = probed(db)
  await once(child, 'exit')
  await sleep(1000)
  await p.stop()
  const rows = p.rows()
  expect(rows).toMatchObject([{ reading: 'write_lock_busy', cause: null }])
  expect(rows[0]?.detail).toContain(`pid ${String(child.pid)} `)
  expect(rows[0]?.value).toBeGreaterThanOrEqual(1)
  expect(rows[0]?.value).toBeLessThanOrEqual(2.5)
}, 10_000)

it('records a 0.7 s hold without holders', async () => {
  const p = probed()
  await once(await held(p.path, 700), 'exit')
  await sleep(1000)
  await p.stop()
  expect(p.rows()).toMatchObject([{ detail: null }])
}, 10_000)

it('records nothing with no hold', async () => {
  const p = probed()
  await sleep(1200)
  await p.stop()
  expect(p.rows()).toEqual([])
}, 10_000)

it('records nothing for a spell open when it stops', async () => {
  const p = probed()
  const child = await held(p.path, 5000)
  await sleep(1200)
  await p.stop()
  child.kill()
  expect(p.rows()).toEqual([])
}, 10_000)
