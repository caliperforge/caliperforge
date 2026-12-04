import Database from 'better-sqlite3'
import { chmodSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Provider } from '../providers/kind.ts'
import { srcDir } from '../sequencer/workspace.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'

/** The copy journals DELETE so a read-only open of it needs no `-shm`. */
export function copied(db: Db, root: string, plan: PlanRow): string {
  const file = join(srcDir(root, plan.id), '.cf/measure', String(plan.id), 'cf.db')
  rmSync(file, { force: true })
  mkdirSync(dirname(file), { recursive: true })
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
  const copy = new Database(file)
  copy.pragma('journal_mode = DELETE')
  copy.close()
  chmodSync(file, 0o444)
  return `\n\n# cf.db\n\n.cf/measure/${String(plan.id)}/cf.db`
}

export function scratched(root: string, plan: PlanRow, provider: Provider): Provider {
  const dir = join(srcDir(root, plan.id), '.cf/measure', String(plan.id), 'tmp')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return { ...provider, fire: (packet) => provider.fire({ ...packet, env: { ...packet.env, TMPDIR: dir } }) }
}
