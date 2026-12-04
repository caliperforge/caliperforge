import type { Command } from 'commander'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { LOCKED, open, type Db } from '../store/index.ts'
import { addReading } from '../store/readings.ts'
import type { Cli } from './cf-lanes.ts'

const EVERY = 500
const SNAPSHOT = 1000

interface Spell { from: number; detail?: string | null }

export async function probe(store: Db, path: string, running: () => boolean): Promise<void> {
  const sampler = open(path)
  sampler.pragma('busy_timeout = 0')
  let spell: Spell | null = null
  while (running()) {
    const now = Date.now()
    if (busy(sampler)) {
      spell ??= { from: now }
      if (spell.detail === undefined && now - spell.from >= SNAPSHOT) spell.detail = holders(path)
    } else if (spell !== null) {
      addReading(store, { at: new Date(spell.from).toISOString(), reading: 'write_lock_busy', cause: null,
        value: (now - spell.from) / 1000, detail: spell.detail ?? null })
      spell = null
    }
    await sleep(Math.max(0, now + EVERY - Date.now()))
  }
  sampler.close()
}

export function registerProbe(cf: Command, { root, db }: Cli): void {
  cf.command('probe').description('try the cf.db write lock every 500 ms and record each busy spell')
    .action(() => probe(db(), join(root, 'cf.db'), () => true))
}

function busy(sampler: Db): boolean {
  try {
    sampler.exec('BEGIN IMMEDIATE')
  } catch (error) {
    if (error instanceof Error && error.message.includes(LOCKED)) return true
    throw error
  }
  sampler.exec('ROLLBACK')
  return false
}

function holders(path: string): string | null {
  const pids = listed('lsof', ['-t', '--', path]).split('\n').filter((pid) => pid !== '' && Number(pid) !== process.pid)
  if (pids.length === 0) return null
  const entries = listed('ps', ['-o', 'pid=,command=', '-p', pids.join(',')]).split('\n').flatMap((line) => {
    const [, pid, command] = /^\s*(\d+)\s(.*)$/.exec(line) ?? []
    return command === undefined ? [] : [`pid ${String(pid)} ${command}`]
  })
  return entries.length === 0 ? null : entries.join('; ')
}

/** Both exit 1 with nothing on stdout when no listed process has the file open or is still alive. */
function listed(command: string, args: string[]): string {
  const out = spawnSync(command, args, { encoding: 'utf8' })
  if (out.error !== undefined) throw out.error
  if (out.status === 1 && out.stdout === '') return ''
  if (out.status !== 0) throw new Error(`${command} exited ${String(out.status)}: ${out.stderr}`)
  return out.stdout
}
