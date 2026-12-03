import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { manifest } from '../checks/manifest.ts'
import { bare } from '../providers/kind.ts'
import type { Run } from '../store/events.ts'
import { rules as stored, upsertRule, type Db } from '../store/index.ts'

const Roster = z.object({
  seats: z.array(z.string()).min(1),
  digests: z.record(
    z.string(),
    z.object({ manifest: z.string().length(64), prompt: z.string().length(64) }),
  ),
})

const Written = Roster.extend({ digests: z.record(z.string(), z.record(z.string(), z.string())).catch({}) })

export const WRITERS = new Set(['Write', 'Edit', 'NotebookEdit', 'Bash', 'MultiEdit'])
const LOOK = 'Bash(cf look:*)'
const GH = 'Bash(gh api:*)'

export const Seat = z.object({
  seat: z.string(),
  model: z.string(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
  tools: z.array(z.string()),
  reads: z.array(z.string()).optional(),
  write_paths: z.array(z.string()),
}).refine((s) => s.write_paths.length > 0 || !s.tools.some((t) => t !== LOOK && t !== GH && WRITERS.has(bare(t))), {
  message: `a seat with no write_paths may hold none of ${[...WRITERS].join(', ')}, save ${LOOK} and ${GH}`,
  path: ['tools'],
})

export type Seat = z.infer<typeof Seat>

interface Rule {
  id: string
  kind: 'roster' | 'rail' | 'card'
  path: string
  content_hash: string
}

export function rules(root: string): Rule[] {
  const rails = digest(join(root, 'rules/rails.yaml'))
  const tight = digest(join(root, 'rules/tight.md'))
  const senior = digest(join(root, 'rules/senior.md'))
  const staffing = digest(join(root, 'rules/staffing.yaml'))
  const classes = digest(join(root, 'rules/repo-classes.yaml'))
  const hardware = digest(join(root, 'rules/hardware.yaml'))
  const emulators = digest(join(root, 'rules/emulators.yaml'))
  return [
    { id: 'rules/rails.yaml', kind: 'rail', path: 'rules/rails.yaml', content_hash: rails },
    { id: 'rules/tight.md', kind: 'card', path: 'rules/tight.md', content_hash: tight },
    { id: 'rules/senior.md', kind: 'card', path: 'rules/senior.md', content_hash: senior },
    ...registered(root).map((path) => ({ id: path, kind: 'card' as const, path, content_hash: digest(join(root, path)) })),
    { id: 'rules/repo-classes.yaml', kind: 'card', path: 'rules/repo-classes.yaml', content_hash: classes },
    { id: 'rules/hardware.yaml', kind: 'card', path: 'rules/hardware.yaml', content_hash: hardware },
    { id: 'rules/emulators.yaml', kind: 'card', path: 'rules/emulators.yaml', content_hash: emulators },
    { id: 'rules/limits.md', kind: 'card', path: 'rules/limits.md', content_hash: digest(join(root, 'rules/limits.md')) },
    { id: 'rules/staffing.yaml', kind: 'card', path: 'rules/staffing.yaml', content_hash: staffing },
    ...manifest(root).rails.map((id) => ({ id, kind: 'rail' as const, path: 'rules/rails.yaml', content_hash: rails })),
    ...written(root).seats.map((id) => ({ id, kind: 'card' as const, path: rosterOf(id), content_hash: digest(join(root, rosterOf(id))) })),
  ]
}

export function rosterOf(name: string): string {
  return `rules/roster/${name}.yaml`
}

export function registered(root: string): string[] {
  const folder = join(root, 'rules/registry')
  return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.yaml')).sort().map((name) => `rules/registry/${name}`) : []
}

export function load(db: Db, root: string): Rule[] {
  const rows = rules(root)
  const held = new Map(stored(db).map((r) => [r.id, r.content_hash]))
  const changed = rows.filter((r) => held.get(r.id) !== r.content_hash)
  if (changed.length === 0) return rows
  const at = new Date().toISOString()
  db.transaction(() => { for (const rule of changed) upsertRule(db, { ...rule, loaded_at: at }) })()
  return rows
}

export function seat(root: string, name: string, mode?: Run['mode']): { manifest: Seat; prompt: string; hash: string } {
  const file = rosterOf(name)
  const want = listed(root).digests[name]
  if (want === undefined) throw new Error(`seat "${name}" is absent from ${file}`)
  const paths = { manifest: join(root, 'seats', name, 'manifest.yaml'), prompt: join(root, 'seats', name, 'prompt.md') }
  for (const key of ['manifest', 'prompt'] as const) {
    if (digest(paths[key]) !== want[key]) throw new Error(`seat "${name}" ${key} does not match its digest in ${file}`)
  }
  const prompt = readFileSync(paths.prompt, 'utf8')
  return {
    manifest: Seat.parse(parse(readFileSync(paths.manifest, 'utf8'))),
    prompt: mode === undefined ? prompt : `${prompt}\n${readFileSync(join(root, 'seats/modes', `${mode}.md`), 'utf8')}`,
    hash: digest(join(root, file)),
  }
}

export function tight(root: string): string {
  return readFileSync(join(root, 'rules/tight.md'), 'utf8')
}

export function senior(root: string): string {
  return readFileSync(join(root, 'rules/senior.md'), 'utf8')
}

export function listed(root: string): z.infer<typeof Roster> {
  return Roster.parse(read(root))
}

/** The roster as it stands, digests and mispastes alike: what `listed()` refuses is what `cf digests` repairs. */
export function written(root: string): z.infer<typeof Written> {
  return Written.parse(read(root))
}

function read(root: string): unknown {
  const seats = readdirSync(join(root, 'rules/roster')).filter((name) => name.endsWith('.yaml')).sort().map((name) => name.slice(0, -'.yaml'.length))
  return { seats, digests: Object.fromEntries(seats.map((name) => [name, parse(readFileSync(join(root, rosterOf(name)), 'utf8'))])) }
}

export function expected(root: string): Record<string, { manifest: string; prompt: string }> {
  return Object.fromEntries(written(root).seats.map((name) => [name, {
    manifest: digest(join(root, 'seats', name, 'manifest.yaml')),
    prompt: digest(join(root, 'seats', name, 'prompt.md')),
  }]))
}

export function digest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}
