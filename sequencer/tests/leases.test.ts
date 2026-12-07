import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, test, vi } from 'vitest'
import { dryLines, tickNote } from '../../cli/brief.ts'
import { planRow } from '../../runner/index.ts'
import { eventsOf, runRows } from '../../store/events.ts'
import { width } from '../../store/lanes.ts'
import { migrate, open } from '../../store/index.ts'
import { alive, beat, BEAT, clear, held, holder, holding, take } from '../../store/leases.ts'
import { advance, dropPlan, waiting } from '../../store/plans.ts'
import { last, receipt } from '../../store/ticks.ts'
import { unleased } from '../../store/unleased.ts'
import { dry, tick } from '../index.ts'
import { CARRIED, inFlight, internalPlan, ours, plan, stub, world, type World } from './world.ts'

const repo = join(import.meta.dirname, '../..')

const ID = 2
const SECOND = 3
const THIRD = 4

/** Our own issue alone in the one lane, walked to the build step, where a seat is what takes the time. */
async function built(): Promise<World> {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, ID)
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  return w
}

test('two racing ticks step once; the loser leaves no run row',async () => {
  const w = await built()
  const first = inFlight(w)
  expect(await tick(w.db, w.root, stub(CARRIED))).toEqual([])
  expect((await first).map((f) => f.plan)).toEqual([ID])
  expect(runRows(w.db).filter((r) => r.step === 2)).toHaveLength(1)
  expect(plan(w.db, ID).step).toBe(3)
  expect(held(w.db)).toEqual([])
})

test('take loses to a live holder, wins past the ceiling',async () => {
  const w = await built()
  const now = new Date()
  expect(take(w.db, ID, now)).toMatchObject({ plan: ID, pid: process.pid, stole: null })
  expect(take(w.db, ID, now)).toBeNull()
  expect(holder(w.db, ID, now)).toMatchObject({ pid: process.pid, taken_at: now.toISOString() })

  clear(w.db, ID)
  take(w.db, ID, new Date(now.getTime() - 4 * 3600_000))
  expect(held(w.db, now)).toEqual([])
  expect(take(w.db, ID, now)).toMatchObject({ stole: process.pid })
})

test('a live holder beaten past the ceiling keeps its lease', async () => {
  const w = await built()
  take(w.db, ID, new Date(Date.now() - 4 * 3600_000))
  beat(w.db, ID)
  expect(take(w.db, ID, new Date(), 7)).toBeNull()
})

test('a beat leaves a dead holder\'s lease to be taken', async () => {
  const w = await built()
  const dead = spawnSync('/usr/bin/true').pid
  take(w.db, ID, new Date(), dead)
  beat(w.db, ID)
  expect(take(w.db, ID)).toMatchObject({ pid: process.pid, stole: dead })
})

test('a dead holder\'s lease is taken; the receipt names its pid',async () => {
  const w = await built()
  const dead = spawnSync('/usr/bin/true').pid
  take(w.db, ID, new Date(), dead)
  expect(held(w.db)).toEqual([])

  const fired = await tick(w.db, w.root, stub(CARRIED))
  expect(fired.map((f) => f.plan)).toEqual([ID])
  expect(tickNote(fired)).toContain(`took over pid ${String(dead)}`)
  expect(held(w.db)).toEqual([])
})

test('alive rethrows a kill error other than EPERM or ESRCH', () => {
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('x'), { code: 'EINVAL' }) })
  try {
    expect(() => alive(1)).toThrow('x')
  } finally {
    kill.mockRestore()
  }
})

/** A file store with one plan leased to this process, its busy wait cut to 50 ms. */
function leased() {
  const path = join(mkdtempSync(join(tmpdir(), 'cf-busy-')), 'cf.db')
  const db = open(path)
  migrate(db, join(repo, 'schema'))
  db.pragma('busy_timeout = 50')
  const id = planRow(db)
  return { path, db, id, taken: take(db, id) }
}

test('a beat on a locked store is skipped, not thrown', async () => {
  const { path, db, id, taken } = leased()
  const blocker = open(path)
  blocker.exec('BEGIN IMMEDIATE')
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    await holding(db, id, () => {
      expect(() => vi.advanceTimersByTime(BEAT)).not.toThrow()
      blocker.exec('COMMIT')
      expect(holder(db, id)?.taken_at).toBe(taken?.taken_at)
      return Promise.resolve()
    })
    expect(write.mock.calls).toEqual([[`cf: store busy at the lease beat plan ${String(id)}, next beat in 60 s\n`]])
  } finally {
    vi.useRealTimers()
    write.mockRestore()
  }
})

test('a beat error other than a locked store still throws', async () => {
  const { db, id } = leased()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('x'), { code: 'EINVAL' }) })
  try {
    await holding(db, id, () => {
      expect(() => vi.advanceTimersByTime(BEAT)).toThrow('x')
      return Promise.resolve()
    })
  } finally {
    kill.mockRestore()
    vi.useRealTimers()
  }
})

/** A built plan left running and tagged `leased`, as a tick that died mid-step leaves it. */
async function stranded(): Promise<World> {
  const w = await built()
  advance(w.db, plan(w.db, ID), 2)
  waiting(w.db, [{ plan: ID, why: 'leased' }])
  return w
}

test('D1 running+leased with no lease is re-queued and fired', async () => {
  const w = await stranded()
  expect((await tick(w.db, w.root, stub(CARRIED))).map((f) => f.plan)).toEqual([ID])
  expect(eventsOf(w.db, ID, 'requeue')).toEqual([{ actor: 'tick', outcome: 'pass', message: 'running with no lease' }])
  expect(held(w.db)).toEqual([])
})

test('D2 running+leased under a live lease stays running', async () => {
  const w = await stranded()
  take(w.db, ID)
  expect(await tick(w.db, w.root, stub(CARRIED))).toEqual([])
  expect(plan(w.db, ID).state).toBe('running')
  expect(eventsOf(w.db, ID, 'requeue')).toEqual([])
})

test('a job that ends clears the leased tag a racer wrote', async () => {
  const w = await built()
  const building = inFlight(w, 1500)
  expect(await tick(w.db, w.root, stub(CARRIED))).toEqual([])
  expect(plan(w.db, ID).wait_reason).toBe('leased')
  await building
  expect(plan(w.db, ID)).toMatchObject({ state: 'running', wait_reason: null })
  expect(unleased(w.db, [])).toEqual([])
})

test('a slow seat holds one slot; the width holds across ticks',async () => {
  const w = await built()
  width(w.db, 1, 2)
  const building = inFlight(w, 1500)
  internalPlan(w.db, w.root, SECOND, 'a second internal plan', 35)
  internalPlan(w.db, w.root, THIRD, 'a third internal plan', 36)

  const second = await tick(w.db, w.root, stub(CARRIED))
  expect(second.map((f) => f.plan)).toEqual([SECOND])
  expect(held(w.db).map((l) => l.plan)).toEqual([ID])
  expect([...(await building), ...second].map((f) => f.plan)).toEqual([ID, SECOND])
  expect(plan(w.db, THIRD).step).toBe(0)
})

test('nothing unheld to step: a receipt of 0, exit 0',async () => {
  const w = await built()
  take(w.db, ID)
  const fired = await tick(w.db, w.root, stub(CARRIED))
  expect(fired).toEqual([])
  receipt(w.db, { at: new Date().toISOString(), hhmm: '09:00', dry: false, pipes: 1, fired: fired.length,
    exit: fired.some((f) => f.outcome === 'refuse') ? 1 : 0, note: tickNote(fired) })
  expect(last(w.db)[0]).toMatchObject({ fired: 0, exit: 0, note: 'nothing to fire' })
})

test('a dry tick takes no lease and names each holder\'s pid',async () => {
  const w = await built()
  const now = new Date()
  take(w.db, ID, now)
  const would = dry(w.db, now)
  expect(would.would).toEqual([])
  expect(would.held).toEqual([{ plan: ID, pid: process.pid, taken_at: now.toISOString() }])
  expect(dryLines(would)).toContain(`  plan ${String(ID)}\tleased by pid ${String(process.pid)}\t`)
  expect(held(w.db, now)).toHaveLength(1)
})

test('the plist\'s tick.sh returns before its tick finishes', async () => {
  expect(readFileSync(join(repo, 'launchd/com.caliperforge.tick.plist'), 'utf8'))
    .toContain('<string>/Users/michael/cf_v2_tick/launchd/tick.sh</string>')
  // This temp directory is not a git repository, so the script's refresh fails and the tick
  // still fires -- the case a fetch that cannot reach the remote has to behave like.
  const dir = mkdtempSync(join(tmpdir(), 'cf-tick-'))
  const fired = join(dir, 'fired')
  for (const sub of ['launchd', 'cli']) mkdirSync(join(dir, sub))
  cpSync(join(repo, 'launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'),
    `setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(fired)}, 'fired') }, 600)\n`)

  const began = Date.now()
  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')])
  expect(Date.now() - began).toBeLessThan(600)
  expect(existsSync(fired)).toBe(false)
  await sleep(2000)
  expect(readFileSync(fired, 'utf8')).toBe('fired')
})

test('tick.sh puts an executable .cf/bin/cf first on PATH', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-tick-'))
  const found = join(dir, 'found')
  for (const sub of ['launchd', 'cli']) mkdirSync(join(dir, sub))
  cpSync(join(repo, 'launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'), `require('node:fs').writeFileSync(${JSON.stringify(found)}, `
    + `require('node:child_process').execSync('command -v cf').toString())\n`)

  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')])
  for (let at = 0; at < 40 && !existsSync(found); at += 1) await sleep(100)
  expect(readFileSync(found, 'utf8')).toBe(`${dir}/.cf/bin/cf\n`)
})

test('tick.sh puts ~/.foundry/bin on PATH', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-tick-'))
  const found = join(dir, 'found')
  for (const sub of ['launchd', 'cli']) mkdirSync(join(dir, sub))
  cpSync(join(repo, 'launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'), `require('node:fs').writeFileSync(${JSON.stringify(found)}, `
    + `process.env.PATH)\n`)

  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')], { env: { ...process.env, HOME: dir } })
  for (let at = 0; at < 40 && !existsSync(found); at += 1) await sleep(100)
  expect(readFileSync(found, 'utf8').split(':')).toContain(`${dir}/.foundry/bin`)
})

test('tick.sh leaves CARGO_TARGET_DIR unset for each job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-tick-'))
  const found = join(dir, 'found')
  for (const sub of ['launchd', 'cli']) mkdirSync(join(dir, sub))
  cpSync(join(repo, 'launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'), `require('node:fs').writeFileSync(${JSON.stringify(found)}, `
    + `process.env.CARGO_TARGET_DIR ?? 'unset')\n`)

  const env = { ...process.env }
  delete env.CARGO_TARGET_DIR
  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')], { env })
  for (let at = 0; at < 40 && !existsSync(found); at += 1) await sleep(100)
  expect(readFileSync(found, 'utf8')).toBe('unset')
})

test('tick.sh starts no third tick while two are running', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-tick-'))
  const pids = join(dir, 'pids')
  for (const sub of ['launchd', 'cli']) mkdirSync(join(dir, sub))
  cpSync(join(repo, 'launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'), `require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')\n`
    + 'setTimeout(() => {}, 20000)\n')
  const started = (): string[] => existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n') : []
  const skips = (): string[] =>
    readFileSync(join(dir, '.cf/tick.log'), 'utf8').split('\n').filter((line) => line.startsWith('tick skipped'))

  for (const want of [1, 2]) {
    execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')])
    for (let at = 0; at < 40 && started().length < want; at += 1) await sleep(100)
    expect(started()).toHaveLength(want)
  }
  expect(skips()).toEqual([])
  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')])
  await sleep(1000)
  expect(started()).toHaveLength(2)
  expect(skips()).toEqual(['tick skipped: 2 ticks running'])
  for (const pid of started()) process.kill(Number(pid))
})
