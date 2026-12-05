import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { expect, test, vi } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { enable, pipes } from '../../store/lanes.ts'
import { addPlan, pipeNamed } from '../../store/plans.ts'
import { receipt } from '../../store/ticks.ts'
import { unread } from '../inbox.ts'
import { CRASHED, down, liveness, livenessLine, watch } from '../watch.ts'

const schema = join(import.meta.dirname, '../../schema')

vi.mock('playwright-core', () => { throw new Error('playwright-core failed to load') })
vi.mock('../../sequencer/workspace.ts', () => { throw new Error('sequencer/workspace.ts failed to load') })
vi.mock('../../templates/pr-path.ts', () => { throw new Error('templates/pr-path.ts failed to load') })

// 14:00Z is 08:00 in Guatemala, inside every pipe's 07:00 to 22:00 window.
const NOW = new Date('2026-09-25T14:00:00.000Z')

function world(open = true): Db {
  const db = fresh(schema)
  for (const p of pipes(db)) enable(db, p.id, open)
  return db
}

function tickAt(db: Db, minutesAgo: number, note = 'nothing to fire', dry = false): void {
  const at = new Date(NOW.getTime() - minutesAgo * 60000).toISOString()
  receipt(db, { at, hhmm: '08:00', dry, pipes: 1, fired: 0, exit: 0, note })
}

interface Row { fired: number; exit: number; note: string }

const NORMAL = { fired: 0, exit: 0, note: 'nothing to fire' }
const HALT = { fired: 0, exit: 1,
  note: 'live tree is behind 0123456789ab: HEAD cannot fast-forward to 0123456789ab: Aborting; local change in src/hello.ts' }
const CRASH = { fired: 0, exit: 1, note: `${CRASHED}tick failed` }

/** One receipt a minute, the last `ago` minutes before NOW. */
function receipts(db: Db, rows: Row[], ago = 0): void {
  rows.forEach((row, i) => {
    const at = new Date(NOW.getTime() - (ago + rows.length - 1 - i) * 60000).toISOString()
    receipt(db, { at, hhmm: '08:00', dry: false, pipes: 1, ...row })
  })
}

function halts(n: number): Row[] {
  return Array.from({ length: n }, () => HALT)
}

function watched(rows: Row[], open = true): string[] {
  const db = world(open)
  const root = mkdtempSync(join(tmpdir(), 'cf-halt-'))
  const posted: string[] = []
  receipts(db, rows)
  watch(db, root, NOW, (title) => void posted.push(title))
  watch(db, root, NOW, (title) => void posted.push(title))
  return posted
}

test('a lasting halt is down once with its note, then up once', () => {
  const db = world()
  const root = mkdtempSync(join(tmpdir(), 'cf-halt-'))
  const posted: { title: string; body: string }[] = []
  const post = (title: string, body: string): void => void posted.push({ title, body })
  receipts(db, [NORMAL, ...halts(31)], 1)
  expect(liveness(db, NOW)).toMatchObject({ stale: true, minutes: 32, halt: HALT.note })
  watch(db, root, NOW, post)
  watch(db, root, NOW, post)
  expect(posted.map((p) => p.title)).toEqual(['CaliperForge · the machine is down'])
  expect(posted[0]?.body).toContain(HALT.note)
  receipts(db, [{ fired: 1, exit: 0, note: 'pr-path plan 2 step 7 batch pass' }])
  watch(db, root, NOW, post)
  watch(db, root, NOW, post)
  expect(posted.slice(1).map((p) => p.title)).toEqual(['CaliperForge · the machine is running again'])
  expect(existsSync(join(root, '.cf/watch.alerted'))).toBe(false)
})

test('nine halts, or halts in a closed window, post nothing', () => {
  expect(watched([NORMAL, ...halts(9)])).toEqual([])
  expect(watched([NORMAL, ...halts(31)], false)).toEqual([])
})

test('crashUnchanged', () => {
  expect(watched(Array.from({ length: 30 }, () => CRASH))).toEqual(['CaliperForge · the machine is down'])
  const db = world()
  receipts(db, [CRASH])
  expect(liveness(db, NOW).crash).toBe('tick failed')
})

test('tickLogs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ticklog-'))
  for (const sub of ['launchd', 'cli', '.cf']) mkdirSync(join(dir, sub))
  cpSync(join(import.meta.dirname, '../../launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'), "process.stderr.write('stub tick failed\\n')\n")
  const log = join(dir, '.cf/tick.log')
  writeFileSync(log, 'line\n'.repeat(6000))
  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')])
  const lines = (): string[] => readFileSync(log, 'utf8').trimEnd().split('\n')
  await expect.poll(() => lines().at(-1), { timeout: 5000 }).toBe('stub tick failed')
  expect(lines().length).toBeLessThanOrEqual(5001)
})

test('tickPathHasSolanaRelease', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-tickpath-'))
  const home = mkdtempSync(join(tmpdir(), 'cf-tickhome-'))
  for (const sub of ['launchd', 'cli', '.cf']) mkdirSync(join(dir, sub))
  cpSync(join(import.meta.dirname, '../../launchd/tick.sh'), join(dir, 'launchd/tick.sh'))
  writeFileSync(join(dir, 'cli/cf.ts'), "process.stderr.write(process.env.PATH + '\\n')\n")
  const log = join(dir, '.cf/tick.log')
  writeFileSync(log, '')
  execFileSync('/bin/sh', [join(dir, 'launchd/tick.sh')], { env: { ...process.env, HOME: home } })
  const solana = join(home, '.local/share/solana/install/active_release/bin')
  const path = (): string[] => (readFileSync(log, 'utf8').trimEnd().split('\n').at(-1) ?? '').split(':')
  await expect.poll(path, { timeout: 5000 }).toContain(solana)
  expect(path()).toEqual(expect.arrayContaining([join(home, '.cargo/bin'), join(home, '.foundry/bin'), join(home, '.avm/bin'), '/opt/homebrew/opt/openjdk/bin']))
  const cf = path().findIndex((p) => p.endsWith('/.cf/bin'))
  expect(cf).toBeGreaterThanOrEqual(0)
  expect(cf).toBeLessThan(path().indexOf(solana))
})

/** Every repo file a module loads: its relative imports and re-exports, less those erased as `import type`. */
function loads(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen
  seen.add(file)
  for (const m of readFileSync(file, 'utf8').matchAll(/^(?:import|export) (?!type )[^']*from '(\.[^']+)'/gm)) loads(join(dirname(file), m[1] ?? ''), seen)
  return seen
}

test('watchLoadsAlone', async () => {
  const repo = join(import.meta.dirname, '../..')
  expect([...loads(join(repo, 'cli/watch-main.ts'))].map((f) => relative(repo, f)).filter((f) => /^(sequencer|templates)\//.test(f))).toEqual([])
  const dir = mkdtempSync(join(tmpdir(), 'cf-watch-main-'))
  cpSync(schema, join(dir, 'schema'), { recursive: true })
  const db = open(join(dir, 'cf.db'))
  migrate(db, join(dir, 'schema'))
  db.exec("UPDATE pipes SET enabled = 1, window_start = '00:00', window_end = '23:59'")
  tickAt(db, 20)
  db.close()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  await import('../watch-main.ts')
  vi.useRealTimers()
  expect(existsSync(join(dir, '.cf/watch.alerted'))).toBe(true)
})

test('a real tick a minute ago is alive', () => {
  const db = world()
  tickAt(db, 1)
  expect(liveness(db, NOW)).toMatchObject({ minutes: 1, crash: null, stale: false })
})

test('eleven quiet minutes in an open window is down', () => {
  const db = world()
  tickAt(db, 11)
  tickAt(db, 0, 'dry', true)
  expect(liveness(db, NOW).stale).toBe(true)
})

test('a closed window is never down', () => {
  const db = world(false)
  tickAt(db, 600)
  expect(liveness(db, NOW).stale).toBe(false)
})

test('a crash receipt is down at once and names the error', () => {
  const db = world()
  tickAt(db, 0, `${CRASHED}Command failed: git diff c25df73`)
  const l = liveness(db, NOW)
  expect(l.stale).toBe(true)
  expect(livenessLine(db, l)).toContain('crashed: Command failed: git diff c25df73')
})

test('a stall alerts once, and its end alerts once', () => {
  const db = world()
  const root = mkdtempSync(join(tmpdir(), 'cf-watch-'))
  const posted: string[] = []
  const post = (title: string): void => void posted.push(title)
  tickAt(db, 20)
  watch(db, root, NOW, post)
  watch(db, root, NOW, post)
  expect(posted).toEqual(['CaliperForge · the machine is down'])
  tickAt(db, 0)
  watch(db, root, NOW, post)
  expect(posted.at(-1)).toBe('CaliperForge · the machine is running again')
  expect(existsSync(join(root, '.cf/watch.alerted'))).toBe(false)
})

test('a reporter whose store fails records it and rethrows', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-down-'))
  expect(() => { down(() => { throw new Error('store gone') }, root, NOW, new Error('tick failed'), () => undefined) })
    .toThrow('store gone')
  expect(unread(root)).toEqual([expect.objectContaining({ kind: 'crashed', note: 'store gone' })])
})

test('a reporter with a store leaves a crash receipt and alerts', () => {
  const db = world()
  const root = mkdtempSync(join(tmpdir(), 'cf-down-'))
  const posted: string[] = []
  down(() => db, root, NOW, new Error('tick failed'), (title) => void posted.push(title))
  expect(liveness(db, NOW).crash).toBe('tick failed')
  expect(posted).toEqual(['CaliperForge · the machine is down'])
  expect(unread(root)).toEqual([])
})

test('a lane off with jobs alerts once, not again until back on', () => {
  const db = world()
  const root = mkdtempSync(join(tmpdir(), 'cf-lanes-'))
  tickAt(db, 0)
  const pr = pipeNamed(db, 'pr-path')
  if (pr === null) throw new Error('no pr-path pipe')
  addPlan(db, { pipe_id: pr.id, target_id: null, template: 'pr_path', state: 'running', queued_at: '2026-09-25', step: 2,
    lane: 'machine', seat: 'typescript_specialist', origin: 'https://github.com/caliperforge/caliperforge/issues/1' })
  enable(db, pr.id, false)
  const posted: string[] = []
  const post = (title: string, body: string): void => void posted.push(`${title}: ${body}`)
  watch(db, root, NOW, post)
  watch(db, root, NOW, post)
  expect(posted).toHaveLength(1)
  expect(posted[0]).toContain('pr-path (1 job waiting)')
  enable(db, pr.id, true)
  watch(db, root, NOW, post)
  expect(existsSync(join(root, '.cf/watch.lanes'))).toBe(false)
})
