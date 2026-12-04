import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { reader } from '../../store/metrics.ts'
import { idle } from './idle.ts'
import { plans } from './plans.ts'
import { unreached } from './scan.ts'

const { positionals, values } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { db: { type: 'string' }, plans: { type: 'boolean' } } })
const [root = '.'] = positionals

process.setUncaughtExceptionCaptureCallback((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
if (values.plans === true) planned(positionals)
else if (values.db === undefined) {
  const rows = unreached(root).sort((a, b) => a.kind.localeCompare(b.kind) || a.at.localeCompare(b.at, undefined, { numeric: true }))
  for (const r of rows) process.stdout.write(`${r.kind}\t${r.at}\t${r.name}\t${r.looked}\n`)
  process.stdout.write(`${String(rows.length)} unreached\n`)
} else {
  const rows = idle(root, reader(values.db)).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  for (const r of rows) process.stdout.write(`${r.kind}\t${r.name}\t${r.last}\t${r.count}\n`)
  process.stdout.write(`${String(rows.length)} idle\n`)
}

function planned([db = 'cf.db', given]: string[]): void {
  if (!existsSync(db)) throw new Error(`no database at ${db}`)
  const log = given ?? prepared()
  const statements = readFileSync(log, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as string)
  const { listed, skipped } = plans(db, statements)
  for (const p of listed.sort((a, b) => a.kind.localeCompare(b.kind) || b.ms - a.ms)) {
    process.stdout.write(`${p.kind}\t${p.table}\t${String(p.rows)} rows\t${p.ms.toFixed(1)} ms\t${p.sql.replace(/\s+/g, ' ')}\n`)
  }
  process.stdout.write(`${String(listed.length)} listed, ${String(skipped)} skipped\n`)
}

function prepared(): string {
  const log = join(mkdtempSync(join(tmpdir(), 'cleanup-plans-')), 'prepared.log')
  const ran = spawnSync('npx', ['vitest', 'run'], { cwd: join(import.meta.dirname, '..', '..'), env: { ...process.env, CF_PLANS_LOG: log }, stdio: ['ignore', 'ignore', 'inherit'] })
  if (ran.error !== undefined) throw ran.error
  return log
}
