import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setting } from '../store/drift.ts'
import { logged, loggedSince } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { planById, terminal } from '../store/plans.ts'

const LARGE = 5 * 1024 * 1024
const BULK = new Set(['node_modules', '.git'])
const KEEP = 5
const AGE = 14 * 86_400_000

/** A halted plan can be resumed, so only a done or refused plan's measure clone is compacted. */
export function compact(db: Db): number[] {
  const root = join(homedir(), 'cf_work/measure')
  if (setting(db, 'measure.compact') !== '1' || !existsSync(root)) return []
  const folders = new Set(readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name))
  return terminal(db).filter((id) => folders.has(String(id)) && planById(db, id).state !== 'halted').flatMap((id) => {
    const dir = join(root, String(id))
    const n = pruned(dir)
    if (n === 0) return []
    logged(db, { plan: id, kind: 'compact', actor: 'tick', outcome: 'pass', message: `compacted ${dir}: ${String(n)} paths removed`, pointer: dir, run: null })
    return [id]
  })
}

export function prune(db: Db, root: string, now: Date): string[] {
  const dir = join(root, '.cf')
  if (setting(db, 'backup.prune') !== '1' || !existsSync(dir) || loggedSince(db, 'backup_prune', now.toISOString().slice(0, 10))) return []
  const old = readdirSync(dir).filter((name) => name.startsWith('cf.db.bak-'))
    .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .slice(KEEP)
    .filter((b) => now.getTime() - b.at > AGE)
    .map((b) => b.name)
  for (const name of old) rmSync(join(dir, name))
  logged(db, { plan: null, kind: 'backup_prune', actor: 'tick', outcome: 'pass', message: `pruned ${String(old.length)} cf.db backups from ${dir}`, pointer: dir, run: null }, now.toISOString())
  return old
}

function pruned(dir: string): number {
  let n = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (BULK.has(entry.name) || (entry.isFile() && statSync(path).size >= LARGE)) {
      rmSync(path, { recursive: true, force: true })
      n += 1
    } else if (entry.isDirectory()) n += pruned(path)
  }
  return n
}
