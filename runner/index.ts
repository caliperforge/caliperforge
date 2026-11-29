import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Packet, Provider, Refusal } from '../providers/kind.ts'
import { runLogged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { observed, wall } from '../store/lanes.ts'
import { addPipe, addPlan, pipeNamed } from '../store/plans.ts'
import { load, seat, tight, type Seat } from './rules.ts'

/** The tick's own state inside a plan checkout. A seat writes the repository, never the machine's notes about it. */
const CF = '.cf'

/**
 * A seat building our own kernel writes anywhere in its checkout except `.cf/`. A seat on a
 * stranger's repository keeps the manifest's `write_paths`, the fence a counterparty agreed to.
 */
export function refuse(cwd: string, writePaths: string[], path: string, ours = false): Refusal | null {
  const root = real(cwd)
  const target = real(resolve(root, path))
  if (writePaths.filter(isAbsolute).some((p) => within(real(p), target))) return null
  const rel = relative(root, target)
  const fenced = ours ? [CF] : writePaths
  const under = fenced.some((p) => rel === p || rel.startsWith(`${p}/`))
  const inside = !rel.startsWith('..') && (ours ? !under : under)
  return inside ? null : { origin_kind: 'ruling', origin_ref: 'seat.write_paths', path: rel }
}

function within(dir: string, target: string): boolean {
  const rel = relative(dir, target)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

/** A path not yet on disk resolves through its nearest existing parent, so a new file named through a symlinked `.cf` stays inside the checkout. */
export function real(path: string): string {
  if (existsSync(path)) return realpathSync(path)
  const parent = dirname(path)
  return parent === path ? path : join(real(parent), basename(path))
}

/** A stranger's npm scripts never run on this host (sequencer/rails.ts); their fork CI is their check. */
const OURS_ONLY = ['Bash(npm ', 'Bash(cf look gh:', 'Bash(cf look git:']

export function packet(manifest: Seat, prompt: string, spec: string, issue: string, cwd: string,
  transcript: string, ours = false, fence: string[] = manifest.write_paths): Packet {
  return {
    prompt: `${spec}\n\n${prompt}\n\n# Issue\n\n${issue}`,
    cwd,
    transcript,
    model: manifest.model,
    effort: manifest.effort,
    tools: ours ? manifest.tools : manifest.tools.filter((t) => !OURS_ONLY.some((o) => t.startsWith(o))),
    seat: manifest.seat,
    refuse: (path) => refuse(cwd, fence, path, ours),
  }
}

export async function fire(
  db: Db,
  root: string,
  name: string,
  cwd: string,
  issue: string,
  provider: Provider,
): Promise<{ id: number; text: string }> {
  load(db, root)
  const { manifest, prompt, hash } = seat(root, name)
  const plan = planRow(db)
  const transcript = join(root, '.cf/work', String(plan), 'step-2.transcript.jsonl')
  const fired = await provider.fire({ ...packet(manifest, prompt, tight(root), issue, cwd, transcript), wall: wall(db) })
  const id = runLogged(db, { plan, step: 2, seat: name, rule_hash: hash, provider: provider.name, model: manifest.model,
    effort: manifest.effort, exit: fired.exit, fired })
  observed(db, fired.limits)
  return { id, text: fired.text }
}

export function planRow(db: Db): number {
  if (pipeNamed(db, 'p3-slice') === null) addPipe(db, { name: 'p3-slice', enabled: 0, window_start: '00:00', window_end: '23:59', max_concurrent: 1 })
  return addPlan(db, { pipe_id: Number(pipeNamed(db, 'p3-slice')?.id), target_id: null, template: 'research', state: 'running',
    queued_at: new Date().toISOString(), step: 0, lane: null, seat: null, origin: null })
}
