import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hostValue } from '../providers/credential.ts'
import type { Provider } from '../providers/kind.ts'
import { drop, headSha, maybe, srcDir } from '../sequencer/workspace.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import type { Ran } from './verified.ts'

const backticked = (ask: string): string[] => [...ask.matchAll(/`([^`]+)`/g)].flatMap((m) => (m[1] ?? '').split(/\s+/))

function hashed(src: string, ask: string): Record<string, string> {
  const words = backticked(ask)
    .filter((w) => w !== '' && !w.includes('..') && !/^[/~]/.test(w) && statSync(join(src, w), { throwIfNoEntry: false })?.isFile() === true)
  return Object.fromEntries([...new Set(words)].sort().map((w) => [w, createHash('sha256').update(readFileSync(join(src, w))).digest('hex')]))
}

/** Each key names where a credential lives and never holds one, so a secret such as `AWS_SECRET_ACCESS_KEY` never matches. */
const LIVE = /^(?:AWS_PROFILE|GOOGLE_APPLICATION_CREDENTIALS|[A-Z][A-Z0-9_]*_KEY_(?:ARN|VERSION))$/

function live(ask: string): Record<string, string> {
  return Object.fromEntries(backticked(ask).filter((w) => LIVE.test(w)).flatMap((w) => {
    const value = hostValue(w)
    return value === null ? [] : [[w, value]]
  }))
}

const MEASURING = ['Bash(uv run:*)', 'Bash(forge:*)', 'Bash(medusa:*)', 'Bash(go run:*)', 'Bash(cargo build:*)', 'Bash(cargo run --manifest-path prototypes/mldsa-signer-rs/Cargo.toml:*)', 'Bash(./gradlew installDist:*)', 'Bash(modal run:*)', 'Bash(node tools/cleanup-scan/run.ts:*)', 'Bash(node tools/lasair/run.ts:*)', 'Bash(time:*)', 'Bash(node --import tsx:*)']

/** The copy journals DELETE so a read-only open of it needs no `-shm`. */
export function copied(db: Db, root: string, plan: PlanRow, ask: string): { input: string; saved: Ran[]; measured: boolean } {
  const src = srcDir(root, plan.id)
  const file = join(src, '.cf/measure', String(plan.id), 'cf.db')
  const keyed = join(dirname(file), 'inputs.json')
  const head = headSha(src)
  const before = existsSync(keyed) ? readFileSync(keyed, 'utf8') : null
  if (!existsSync(file) || (JSON.parse(before ?? '{}') as { head?: string }).head !== head) {
    rmSync(file, { force: true })
    mkdirSync(dirname(file), { recursive: true })
    db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
    const copy = new Database(file)
    copy.pragma('journal_mode = DELETE')
    copy.close()
    chmodSync(file, 0o444)
  }
  const { ino, mtimeMs } = statSync(file)
  const inputs = JSON.stringify({ head, ino, mtime: mtimeMs, data: hashed(src, ask) })
  const runs = maybe(root, plan.id, 'runs.json')
  writeFileSync(keyed, inputs)
  const input = `\n\n# cf.db\n\n.cf/measure/${String(plan.id)}/cf.db`
  if (before === inputs && runs !== null) return { input: `${input}\n\n# Measured\n\n${runs}`, saved: JSON.parse(runs) as Ran[], measured: true }
  drop(root, plan.id, 'runs.json')
  return { input, saved: [], measured: false }
}

export function scratched(root: string, plan: PlanRow, provider: Provider, measured: boolean, ask: string): Provider {
  const dir = join(srcDir(root, plan.id), '.cf/measure', String(plan.id), 'tmp')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return { ...provider, fire: (packet) => provider.fire({ ...packet, env: { ...packet.env, ...live(ask), TMPDIR: dir },
    ...(measured ? { tools: packet.tools.filter((t) => !MEASURING.includes(t)) } : {}) }) }
}
