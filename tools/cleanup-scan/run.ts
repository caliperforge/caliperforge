import { parseArgs } from 'node:util'
import { unreached } from './scan.ts'

const { positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true })
const [root = '.'] = positionals

process.setUncaughtExceptionCaptureCallback((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
const rows = unreached(root).sort((a, b) => a.kind.localeCompare(b.kind) || a.at.localeCompare(b.at, undefined, { numeric: true }))
for (const r of rows) process.stdout.write(`${r.kind}\t${r.at}\t${r.name}\t${r.looked}\n`)
process.stdout.write(`${String(rows.length)} unreached\n`)
