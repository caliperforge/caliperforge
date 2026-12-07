import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { digestOf } from '../store/approvals.ts'
import type { Db } from '../store/index.ts'
import { alive } from '../store/leases.ts'
import { waits, type Waited } from '../store/readings.ts'
import { under } from './memory.ts'

/** The host's one heavy slot, the folder `~/cf_work/bin/heavy` takes with `mkdir`. */
const lock = (): string => join(homedir(), 'cf_v2/.cf/heavy.lock')

const field = (name: string): string => {
  const path = join(lock(), name)
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
}

const write = (name: string, value: string): void => {
  writeFileSync(join(lock(), name), `${value}\n`)
}

/** A slot whose `pid` is dead is cleared; one with no `pid` yet is a hand run between its `mkdir` and its `echo $$`. */
export function holder(): { pid: number; label: string; since: string } | null {
  if (!existsSync(lock())) return null
  const pid = field('pid')
  if (pid !== '' && !alive(Number(pid))) {
    rmSync(lock(), { recursive: true, force: true })
    return null
  }
  return { pid: Number(pid), label: field('label'), since: field('since') }
}

export function take(label: string, pid = process.pid, now = new Date(), waited?: Waited, db?: Db): boolean {
  const taken = (db === undefined || !under(db, now)) && claimed(label, pid, now)
  return waits(join(homedir(), 'cf_v2/.cf/heavy.waits', digestOf(label)), taken, now, waited)
}

function claimed(label: string, pid: number, now: Date): boolean {
  if (holder() !== null) return false
  mkdirSync(dirname(lock()), { recursive: true })
  try {
    mkdirSync(lock())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
  write('pid', String(pid))
  write('label', label)
  write('since', `${now.toISOString().slice(0, 19)}Z`)
  return true
}

/** The tick that took the slot hands it to the job it spawned, so the slot lives and dies with that job. */
export function handOver(to: number): void {
  write('pid', String(to))
}

/** Frees the slot only while `pid` holds it: a hand run's or another job's slot is theirs to free. */
export function free(pid: number): void {
  if (field('pid') === String(pid)) rmSync(lock(), { recursive: true, force: true })
}
