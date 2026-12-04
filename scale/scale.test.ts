import { Command } from 'commander'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { expect, it, vi } from 'vitest'
import { registerSession } from '../cli/cf-lanes.ts'
import type { Provider } from '../providers/kind.ts'
import { packet } from '../runner/index.ts'
import { load, rules, seat } from '../runner/rules.ts'
import { stepped } from '../sequencer/settle.ts'
import { logged } from '../store/events.ts'
import { record } from '../store/files.ts'
import { rules as stored } from '../store/index.ts'
import { beat, drop, take, type Taken } from '../store/leases.ts'
import { pipeNamed, planById } from '../store/plans.ts'
import { PLANS, seed, STALE } from './seed.ts'

vi.mock('../cli/gh.ts', async (importOriginal) => ({ ...await importOriginal<object>(), gh: () => [] }))

const root = join(import.meta.dirname, '..')

const CEILING_MS = 100

const WAITER = `
const { parentPort, workerData } = require('node:worker_threads')
const Database = require('better-sqlite3')
const db = new Database(workerData.path)
db.pragma('busy_timeout = 10000')
const stop = new Int32Array(workerData.stop)
const longest = new Float64Array(workerData.longest)
parentPort.postMessage('ready')
while (Atomics.load(stop, 0) === 0) {
  const at = performance.now()
  let locked = false
  try { db.exec('BEGIN IMMEDIATE') } catch (error) { if (!String(error.message).includes('database is locked')) throw error; locked = true }
  longest[0] = Math.max(longest[0], performance.now() - at)
  if (!locked) db.exec('COMMIT')
}
db.close()
`

const idle: Provider = { name: 'claude-agent-sdk', fire: () => Promise.reject(new Error('step 0 fires no seat')) }

async function held(path: string, run: () => unknown): Promise<number> {
  const stop = new SharedArrayBuffer(4)
  const longest = new SharedArrayBuffer(8)
  const worker = new Worker(WAITER, { eval: true, workerData: { path, stop, longest } })
  const exited = once(worker, 'exit')
  try {
    await once(worker, 'message')
    await run()
  } finally {
    Atomics.store(new Int32Array(stop), 0, 1)
    await exited
  }
  return new Float64Array(longest)[0] ?? 0
}

it('reports each hot path and fails on a slow load()', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-scale-'))
  const path = join(dir, 'cf.db')
  const store = seed(path, root)
  const pipe = pipeNamed(store, 'internal')
  if (pipe === null) throw new Error('the seed made no internal pipe')
  const lease: Taken = { plan: PLANS, pid: process.pid, taken_at: new Date().toISOString(), stole: null }
  const files = [...Array(10).keys()].map((n) => ({ path: `scale/f${String(n)}.ts`, is_new: false }))
  expect(stored(store).map((r) => r.content_hash)).toEqual(rules(root).map(() => STALE))
  const paths: [string, () => unknown][] = [
    ['load()', () => load(store, root)],
    ['packet', () => { const s = seat(root, 'brief_writer'); return packet(s.manifest, s.prompt, '', '', root, join(dir, 'packet.transcript.jsonl')) }],
    ['lease take', () => take(store, PLANS)],
    ['beat', () => { beat(store, PLANS) }],
    ['drop', () => { drop(store, PLANS) }],
    ['logged', () => logged(store, { plan: PLANS, kind: 'scale', actor: 'scale', outcome: 'pass', message: 'scale', pointer: null, run: null })],
    ['settle', () => stepped(store, root, pipe, planById(store, PLANS), lease, idle)],
    ['record', () => { record(store, 1, files) }],
    ['cf brief', () => {
      const cf = new Command()
      registerSession(cf, { root, db: () => store, out: () => undefined })
      return cf.parseAsync(['brief'], { from: 'user' })
    }],
  ]
  const holds = new Map<string, number>()
  for (const [name, run] of paths) holds.set(name, await held(path, run))
  const summary = process.env.GITHUB_STEP_SUMMARY
  const rows = [...holds].map(([name, ms]) => `| ${name} | ${(ms / 1000).toFixed(3)} |`).join('\n')
  const table = `| path | longest hold (s) |\n| --- | --- |\n${rows}\n`
  process.stdout.write(table)
  if (summary !== undefined) appendFileSync(summary, table)
  expect(stored(store).filter((r) => r.content_hash === STALE)).toEqual([])
  expect(holds.get('load()')).toBeLessThanOrEqual(CEILING_MS)
})
