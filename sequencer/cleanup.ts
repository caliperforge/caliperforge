import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setting } from '../store/drift.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { planById, terminal } from '../store/plans.ts'

const LARGE = 5 * 1024 * 1024
const BULK = new Set(['node_modules', '.git'])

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
