import { type Dirent, existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setting } from '../store/drift.ts'
import { logged, loggedSince } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { planById, planRows, terminal } from '../store/plans.ts'
import { maybe } from './workspace.ts'

const LARGE = 5 * 1024 * 1024
const BULK = new Set(['node_modules', '.git'])
const KEEP = 5
const AGE = 14 * 86_400_000
const STALE = 7 * 86_400_000
const SPARED = new Set(['measure', 'pay-skills-desk'])

interface Cut {
  name: string
  bytes: number
}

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

export function scratch(db: Db, root: string, now: Date): string[] {
  const work = join(homedir(), 'cf_work')
  // Only the live store knows which plans are open, and a tick on a test store runs with the real home.
  if (setting(db, 'scratch.prune') !== '1' || !existsSync(work) || !existsSync(join(root, 'cf.db'))
    || loggedSince(db, 'scratch_prune', now.toISOString().slice(0, 10))) return []
  const plans = planRows(db)
  const shut = (p: Record<string, unknown>): boolean => p.state === 'done' || p.state === 'refused'
  const named = plans.filter((p) => !shut(p))
    .flatMap((p) => [p.held_why, maybe(root, Number(p.id), 'ask.md'), maybe(root, Number(p.id), 'rulings.md')]).join('\n')
  const since = now.getTime() - STALE
  const cuts = [...tops(work, named, since), ...measures(work, new Set(plans.filter(shut).map((p) => String(p.id))), since)]
  const names = cuts.map((c) => c.name).sort()
  const freed = cuts.reduce((n, c) => n + c.bytes, 0)
  logged(db, { plan: null, kind: 'scratch_prune', actor: 'tick', outcome: 'pass', message: `removed ${String(names.length)} folders, ${String(freed)} bytes freed: ${names.join(' ')}`, pointer: work, run: null }, now.toISOString())
  return names
}

function tops(work: string, named: string, since: number): Cut[] {
  return entries(work)
    .filter((d) => d.isDirectory() && !SPARED.has(d.name) && !/^out-\d+$/.test(d.name) && !named.includes(`cf_work/${d.name}`) && !recent(join(work, d.name), since))
    .map((d) => ({ name: d.name, bytes: removed(join(work, d.name)) }))
}

function measures(work: string, shut: Set<string>, since: number): Cut[] {
  const dir = join(work, 'measure')
  return entries(dir).filter((d) => d.isDirectory() && shut.has(d.name) && !recent(join(dir, d.name), since)).flatMap((d) => {
    const clone = join(dir, d.name)
    const paths = [...entries(clone).filter((e) => e.name !== 'out').map((e) => join(clone, e.name)),
      ...entries(join(clone, 'out')).filter((e) => !e.isFile()).map((e) => join(clone, 'out', e.name))]
    return paths.length === 0 ? [] : [{ name: `measure/${d.name}`, bytes: paths.reduce((n, p) => n + removed(p), 0) }]
  })
}

function entries(dir: string): Dirent[] {
  return existsSync(dir) && lstatSync(dir).isDirectory() ? readdirSync(dir, { withFileTypes: true }) : []
}

function recent(path: string, since: number): boolean {
  const stat = lstatSync(path)
  return stat.isDirectory() ? readdirSync(path).some((name) => recent(join(path, name), since)) : stat.mtimeMs > since
}

function removed(path: string): number {
  const n = bytes(path)
  rmSync(path, { recursive: true, force: true })
  return n
}

function bytes(path: string): number {
  const stat = lstatSync(path)
  return stat.isDirectory() ? readdirSync(path).reduce((n, name) => n + bytes(join(path, name)), 0) : stat.size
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
