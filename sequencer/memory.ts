import { execFileSync } from 'node:child_process'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { count } from '../store/lanes.ts'
import { addSpell, keepSpell, spell } from '../store/readings.ts'

const PAGES = ['Pages free', 'Pages inactive', 'Pages speculative', 'Pages purgeable']

/** Free, inactive, speculative and purgeable pages from `vm_stat` output, in MB. */
export function available(text: string): number {
  const size = /page size of (\d+) bytes/.exec(text)
  if (size === null) throw new Error('vm_stat output has no page size line')
  const pages = PAGES.reduce((sum, line) => {
    const match = new RegExp(`^${line}:\\s+(\\d+)\\.$`, 'm').exec(text)
    if (match === null) throw new Error(`vm_stat output has no ${line} line`)
    return sum + Number(match[1])
  }, 0)
  return Math.floor(pages * Number(size[1]) / 1048576)
}

export const memory = { mb: (): number => available(execFileSync('vm_stat', { encoding: 'utf8' })) }

/** True while available memory is under `host.min_free_mb`; the first check of a spell logs its one `memory_wait`. */
export function under(db: Db, now = new Date()): boolean {
  const mb = memory.mb()
  const floor = count(db, 'host.min_free_mb')
  const open = spell(db)
  if (mb >= floor) {
    if (open !== undefined) keepSpell(db, open.started, open.lowest, now.toISOString())
    return false
  }
  if (open !== undefined) {
    keepSpell(db, open.started, mb, null)
    return true
  }
  const message = `${String(mb)} MB available, under ${String(floor)} MB`
  logged(db, { plan: null, kind: 'memory_wait', actor: 'held', outcome: 'refuse', message, pointer: null, run: null }, now.toISOString())
  addSpell(db, now.toISOString(), mb)
  return true
}

/** The tick.log line of a tick that starts under `host.min_free_mb`, or null when it may run. */
export function skipped(db: Db, now = new Date()): string | null {
  return under(db, now) ? `tick skipped: under host.min_free_mb ${String(count(db, 'host.min_free_mb'))} MB\n` : null
}
