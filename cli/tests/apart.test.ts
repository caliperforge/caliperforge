import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, expect, test, vi } from 'vitest'
import { disk, memory } from '../../sequencer/memory.ts'
import { tick } from '../../sequencer/index.ts'
import { CARRIED, internalPlan, ours, plan, stub, watched, world } from '../../sequencer/tests/world.ts'
import { allEvents } from '../../store/events.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { width } from '../../store/lanes.ts'
import { alive, held } from '../../store/leases.ts'
import { dropPlan } from '../../store/plans.ts'
import { apart } from '../apart.ts'

const APART = new URL('../apart.ts', import.meta.url).href
const STORE = new URL('../../store/index.ts', import.meta.url).href
const MEMORY = new URL('../../sequencer/memory.ts', import.meta.url).href
const SCHEMA = join(import.meta.dirname, '../../schema')

function script(body: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'cf-apart-')), 'lap.mjs')
  writeFileSync(path, body)
  return path
}

function db(): Db {
  const d = open(':memory:')
  migrate(d, SCHEMA)
  return d
}

const marked = (marker: string, then = ''): string => `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(marker)}, '')
${then}`

afterEach(() => { vi.restoreAllMocks() })

test('a signal to the tick group leaves its laps running', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-apart-'))
  const lap = join(dir, 'lap.mjs')
  writeFileSync(lap, `import { renameSync, writeFileSync } from 'node:fs'
const path = ${JSON.stringify(dir)} + '/' + process.argv[3]
writeFileSync(path + '.tmp', String(process.pid))
renameSync(path + '.tmp', path)
setInterval(() => {}, 1000)
`)
  const ticker = join(dir, 'tick.mjs')
  writeFileSync(ticker, `import { apart } from ${JSON.stringify(APART)}
import { migrate, open } from ${JSON.stringify(STORE)}
import { disk, memory } from ${JSON.stringify(MEMORY)}
memory.mb = () => 8000
disk.gb = () => 100
const db = open(':memory:')
migrate(db, ${JSON.stringify(SCHEMA)})
const each = apart(${JSON.stringify(lap)}, db)
each(1, null).catch(() => {})
each(2, null).catch(() => {})
`)
  const tick = spawn(process.execPath, [ticker], { detached: true, stdio: 'ignore' })
  const files = ['1', '2'].map((p) => join(dir, p))
  const pids = (): number[] => files.filter((f) => existsSync(f)).map((f) => Number(readFileSync(f, 'utf8')))
  try {
    for (let at = 0; at < 200 && pids().length < 2; at += 1) await sleep(50)
    const exited = once(tick, 'exit')
    process.kill(-Number(tick.pid), 'SIGTERM')
    await exited
    expect(pids().map(alive)).toEqual([true, true])
  } finally {
    if (tick.exitCode === null && tick.signalCode === null) process.kill(-Number(tick.pid), 'SIGKILL')
    for (const pid of pids()) if (alive(pid)) process.kill(pid, 'SIGKILL')
  }
})

test('a lap that exits 0 resolves to what it fired', async () => {
  vi.spyOn(memory, 'mb').mockReturnValue(8000)
  vi.spyOn(disk, 'gb').mockReturnValue(100)
  await expect(apart(script("process.stdout.write('cf-lap-fired\\t[]\\n')"), db())(1, null)).resolves.toEqual([])
})

test('a lap that exits non-zero is refused', async () => {
  vi.spyOn(memory, 'mb').mockReturnValue(8000)
  vi.spyOn(disk, 'gb').mockReturnValue(100)
  await expect(apart(script('process.exit(3)'), db())(1, null)).rejects.toThrow('cf lap 1 exited 3')
})

test('a lap over the memory floor is spawned', async () => {
  vi.spyOn(memory, 'mb').mockReturnValue(8000)
  vi.spyOn(disk, 'gb').mockReturnValue(100)
  const marker = join(mkdtempSync(join(tmpdir(), 'cf-apart-')), 'ran')
  const lap = script(marked(marker, "process.stdout.write('cf-lap-fired\\t[]\\n')"))
  await expect(apart(lap, db())(1, null)).resolves.toEqual([])
  expect(existsSync(marker)).toBe(true)
})

test('a lap under the memory floor is not spawned; plan waits', async () => {
  vi.spyOn(memory, 'mb').mockReturnValue(1000)
  vi.spyOn(disk, 'gb').mockReturnValue(100)
  const w = world()
  dropPlan(w.db, 1)
  width(w.db, 1, 4)
  ours(w.root)
  internalPlan(w.db, w.root, 2, 'first job', 34)
  const marker = join(mkdtempSync(join(tmpdir(), 'cf-apart-')), 'ran')
  const fired = await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 2), 0, undefined, 1,
    apart(script(marked(marker)), w.db))
  expect(fired).toEqual([])
  expect(existsSync(marker)).toBe(false)
  expect(held(w.db)).toEqual([])
  expect(plan(w.db, 2)).toMatchObject({ state: 'queued', step: 0, retries: 0 })
  expect(allEvents(w.db).filter((e) => e.outcome === 'refuse')).toEqual([{ plan: null, kind: 'memory_wait', actor: 'held',
    outcome: 'refuse', message: '1000 MB available, under 4096 MB' }])
})
