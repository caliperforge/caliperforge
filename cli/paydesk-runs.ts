import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { setting } from '../store/drift.ts'
import type { Db } from '../store/index.ts'

const Summary = z.object({
  job: z.literal('live'),
  date: z.string(),
  status: z.enum(['ok', 'failed']),
  counts: z.object({ attested: z.int(), renewed: z.int(), closed: z.int(), skipped: z.int(), failed: z.int() }).nullable(),
  changes: z.object({ failing: z.array(z.string()), passing: z.array(z.string()), gone: z.array(z.string()) }).nullable(),
  error: z.string().nullable(),
})

type Summary = z.infer<typeof Summary>

const DATED = /^\d{4}-\d{2}-\d{2}$/

export function paydeskRuns(db: Db): string | undefined {
  return setting(db, 'paydesk.runs')?.replace(/^~(?=\/|$)/, homedir())
}

function parsed(path: string): Summary | null {
  try {
    return Summary.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data ?? null
  } catch (e) {
    if (e instanceof SyntaxError) return null
    throw e
  }
}

export function paydeskSection(dir: string | undefined): string {
  const dates = dir !== undefined && existsSync(dir) ? readdirSync(dir).filter((n) => DATED.test(n) && existsSync(join(dir, n, 'summary.json'))).sort() : []
  const date = dates.at(-1)
  if (dir === undefined || date === undefined) return 'pay desk: no run yet\n'
  const run = parsed(join(dir, date, 'summary.json'))
  if (run === null) return `pay desk: ${date}/summary.json unreadable\n`
  const { changes: d, counts: c } = run
  return `pay desk: last run ${date}\t${run.status}\n` +
    (d === null ? '' : `  live\t${String(d.failing.length)} newly failing, ${String(d.passing.length)} newly passing, ${String(d.gone.length)} gone\n`) +
    (c === null ? '' : `  attest\t${String(c.attested)} attested, ${String(c.renewed)} renewed, ${String(c.closed)} closed, ${String(c.skipped)} skipped, ${String(c.failed)} failed\n`) +
    (run.error === null ? '' : `  error\t${run.error}\n`)
}
