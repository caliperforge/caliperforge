import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statfsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { credential } from '../providers/credential.ts'
import { digestOf } from '../store/approvals.ts'
import { eventsOf, logged, ofKind } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { count } from '../store/lanes.ts'
import { alive } from '../store/leases.ts'
import { over } from '../store/over.ts'
import { end, needsCeo, planById, type PlanRow } from '../store/plans.ts'
import { slotWait } from '../store/readings.ts'
import { labelled } from '../templates/asked.ts'
import { work } from '../templates/research.ts'
import { measure } from '../templates/rig.ts'
import type { Ran } from '../templates/verified.ts'
import { rows } from './board.ts'
import { free, handOver, take } from './heavy.ts'
import type { Outcome } from './kind.ts'
import { get, maybe, put, srcDir } from './workspace.ts'

const KIND = 'long_job'

const TAIL = 200

export const RUN = /^\*\*Run:\*\*(.*)$/m

const OUTPUT = /^\*\*Output:\*\*(.*)$/m

const FLOOR = 50

export const disk = { gb: (): number => { const { bavail, bsize } = statfsSync(homedir()); return bavail * bsize / 1e9 } }

/** The hold note when the home volume has under `FLOOR` GB free, logged as a `held` long job; else null. */
function low(db: Db, plan: number, command: string): string | null {
  const gb = disk.gb()
  if (gb >= FLOOR) return null
  const message = `long job held: ${String(Math.floor(gb))} GB free on the home volume, under ${String(FLOOR)} GB: ${command}`
  logged(db, { plan, kind: KIND, actor: 'held', outcome: 'refuse', message, pointer: null, run: null })
  return message
}

interface Job { command: string; out: string; pid: number; at: string; ask?: string; cwd?: string; rows?: Record<string, number> | null }

const jobOf = (root: string, plan: number): Job => JSON.parse(get(root, plan, 'job.json')) as Job

const askDigest = (root: string, plan: number): string => {
  const ask = ['ask.md', 'issue.md'].map((name) => maybe(root, plan, name) ?? '').join('\n')
  return digestOf(['**Run:**', '**Output:**'].map((label) => labelled(ask, label) ?? '').join('\n'))
}

/** The exited job and its exit code, while the ask's Run and Output lines are the ones it was started under. */
function current(db: Db, root: string, plan: number): (Job & { code: string }) | null {
  const newest = eventsOf(db, plan, KIND).at(-1)
  if (newest?.actor !== 'exited') return null
  const text = maybe(root, plan, 'job.json')
  if (text === null) return null
  const job = JSON.parse(text) as Job
  return job.ask === askDigest(root, plan) ? { ...job, code: newest.message.slice('exit '.length) } : null
}

/** The plan's job is queued for the heavy slot or has exited, or its process group is alive and inside `research.long_job_seconds`. */
export function awaited(db: Db, root: string, plan: number, now: Date): boolean {
  if (eventsOf(db, plan, KIND).at(-1)?.actor === 'queued') return true
  const job = jobOf(root, plan)
  if (existsSync(join(job.out, 'job.exit'))) return true
  return alive(-job.pid) && now.getTime() - Date.parse(job.at) < count(db, 'research.long_job_seconds') * 1000
}

/** Starts a fetcher or measurer reply's `**Run:**` command detached, writing to `folder` when given, else the reply's `**Output:**` folder. */
export function launched(db: Db, root: string, plan: PlanRow, reply: string, folder?: string, cwd = srcDir(root, plan.id)): Outcome {
  const [command = '', named] = [RUN, OUTPUT].map((line) => line.exec(reply)?.[1]?.trim())
  const out = folder ?? (named === undefined ? null : work(named))
  if (out === null) return { outcome: 'refuse', spans: ['research.long_job'], note: '**Run:** needs an **Output:** folder under ~/cf_work/' }
  if (!relative(measure(plan.id), out).startsWith('..')) {
    const id = String(plan.id)
    return { outcome: 'refuse', spans: ['research.long_job'], note: `**Output:** ${out} is under ~/cf_work/measure/${id}/, where the fuzz-rig checkout is cut: use ~/cf_work/out-${id}/` }
  }
  const note = low(db, plan.id, command)
  if (note !== null) {
    needsCeo(db, plan, note)
    return { outcome: 'needs_coo', spans: ['research.disk_floor'], note }
  }
  mkdirSync(out, { recursive: true })
  if (!take(label(plan.id, command), process.pid, new Date(), slotWait(db, 'heavy_slot', label(plan.id, command)), db)) {
    put(root, plan.id, 'queued.json', JSON.stringify({ command, out, cwd }))
    logged(db, { plan: plan.id, kind: KIND, actor: 'queued', outcome: 'pass', message: command, pointer: null, run: null })
    return { outcome: 'pass', held: true, spans: [], note: `long job queued for the heavy slot: ${command}` }
  }
  detach(db, root, plan.id, command, out, cwd)
  return { outcome: 'pass', held: true, spans: [], note: `long job started: ${command}` }
}

const label = (plan: number, command: string): string => `plan ${String(plan)}: ${command}`

/** `job.exit` is renamed into place, so a tick never reads it half written. */
function detach(db: Db, root: string, plan: number, command: string, out: string, cwd: string): void {
  const log = join(out, 'job.log')
  rmSync(join(out, 'job.exit'), { force: true })
  const fd = openSync(log, 'w')
  const child = spawn('/bin/sh', ['-c', '(eval "$1"); echo $? > "$2.part"; mv "$2.part" "$2"', 'sh', command, join(out, 'job.exit')],
    { cwd, detached: true, stdio: ['ignore', fd, fd], env: credential().env })
  child.unref()
  closeSync(fd)
  if (child.pid === undefined) {
    free(process.pid)
    throw new Error(`long job did not spawn: ${command}`)
  }
  handOver(child.pid)
  put(root, plan, 'job.json', JSON.stringify({ command, out, pid: child.pid, at: new Date().toISOString(), ask: askDigest(root, plan), cwd, rows: rows(db, plan, out) }))
  logged(db, { plan, kind: KIND, actor: 'started', outcome: 'pass', message: command, pointer: log, run: null })
}

export const running = (db: Db, plan: PlanRow): boolean => {
  const actor = eventsOf(db, plan.id, KIND).at(-1)?.actor
  return actor === 'started' || actor === 'queued'
}

/** The `# Long job` section gather's input gains once the job has exited. */
export function exited(db: Db, root: string, plan: PlanRow): string | null {
  const job = current(db, root, plan.id)
  if (job === null) return null
  const log = join(job.out, 'job.log')
  const tail = readFileSync(log, 'utf8').trimEnd().split('\n').slice(-TAIL).join('\n')
  return `\n\n# Long job\n\n\`${job.command}\` exited ${job.code}; its log, ${log}, ends:\n\n${tail}`
}

/** The exited job as a run an answer may cite, its output the whole of `job.log`. */
export function jobRun(db: Db, root: string, plan: PlanRow): Ran[] {
  const job = current(db, root, plan.id)
  return job === null ? [] : [{ command: job.command, output: readFileSync(join(job.out, 'job.log'), 'utf8') }]
}

export function queued(db: Db): number[] {
  const ended = new Set(over(db))
  const newest = new Map(ofKind(db, KIND).map((e, order) => [e.plan ?? 0, { actor: e.actor, order }]))
  return [...newest].filter(([plan, { actor }]) => actor === 'queued' && !ended.has(plan))
    .sort(([, a], [, b]) => a.order - b.order).map(([plan]) => plan)
}

/** Queues a walled Solana board stage again, once, when a file in its folder has more lines than when its job started. */
function resumed(db: Db, root: string, plan: number, job: Job, walled: string): boolean {
  const before = job.rows
  if (before === undefined || before === null || eventsOf(db, plan, 'resumed_after_wall').length > 0) return false
  if (!Object.entries(rows(db, plan, job.out) ?? {}).some(([name, n]) => n > (before[name] ?? 0))) return false
  put(root, plan, 'queued.json', JSON.stringify({ command: job.command, out: job.out, cwd: job.cwd }))
  logged(db, { plan, kind: KIND, actor: 'queued', outcome: 'pass', message: job.command, pointer: null, run: null })
  logged(db, { plan, kind: 'resumed_after_wall', actor: 'tick', outcome: 'pass',
    message: `${walled} after adding rows: ${job.command}`, pointer: join(job.out, 'job.log'), run: null })
  return true
}

export function longJobs(db: Db, root: string, now: Date): void {
  const seconds = count(db, 'research.long_job_seconds')
  const ended = new Set(over(db))
  const newest = new Map(ofKind(db, KIND).map((e, order) => [e.plan ?? 0, { actor: e.actor, order }]))
  for (const [plan, { actor }] of newest) {
    if (actor !== 'started') continue
    const job = jobOf(root, plan)
    const log = join(job.out, 'job.log')
    const exit = join(job.out, 'job.exit')
    if (existsSync(exit)) {
      logged(db, { plan, kind: KIND, actor: 'exited', outcome: 'pass', message: `exit ${readFileSync(exit, 'utf8').trim()}`, pointer: log, run: null })
      free(job.pid)
      continue
    }
    if (now.getTime() - Date.parse(job.at) < seconds * 1000) continue
    try {
      process.kill(-job.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    logged(db, { plan, kind: KIND, actor: 'walled', outcome: 'refuse', message: `walled at ${String(seconds)}s`, pointer: log, run: null })
    free(job.pid)
    if (ended.has(plan)) continue
    if (resumed(db, root, plan, job, `walled at ${String(seconds)}s`)) continue
    end(db, plan, 'halted', `long job walled at ${String(seconds)}s: ${job.command}`)
  }
  const [next] = queued(db)
  if (next === undefined) return
  const job = JSON.parse(get(root, next, 'queued.json')) as { command: string; out: string; cwd: string }
  const note = low(db, next, job.command)
  if (note !== null) {
    needsCeo(db, planById(db, next), note)
    return
  }
  if (take(label(next, job.command), process.pid, now, slotWait(db, 'heavy_slot', label(next, job.command)), db)) detach(db, root, next, job.command, job.out, job.cwd)
}
