import { parseArgs } from 'node:util'
import { reader } from '../../store/metrics.ts'
import { idle } from './idle.ts'
import { unreached } from './scan.ts'

const { positionals, values } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { db: { type: 'string' } } })
const [root = '.'] = positionals

process.setUncaughtExceptionCaptureCallback((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
if (values.db === undefined) {
  const rows = unreached(root).sort((a, b) => a.kind.localeCompare(b.kind) || a.at.localeCompare(b.at, undefined, { numeric: true }))
  for (const r of rows) process.stdout.write(`${r.kind}\t${r.at}\t${r.name}\t${r.looked}\n`)
  process.stdout.write(`${String(rows.length)} unreached\n`)
} else {
  const rows = idle(root, reader(values.db)).sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
  for (const r of rows) process.stdout.write(`${r.kind}\t${r.name}\t${r.last}\t${r.count}\n`)
  process.stdout.write(`${String(rows.length)} idle\n`)
}
