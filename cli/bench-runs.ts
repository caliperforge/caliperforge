import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { setting } from '../store/drift.ts'
import type { Db } from '../store/index.ts'

const Spend = z.object({
  tokens: z.object({ uncached: z.int(), cache_write: z.int(), cache_read: z.int(), output: z.int() }).nullable(),
  cash: z.number().nullable(),
})

const Summary = z.discriminatedUnion('status', [
  Spend.extend({
    status: z.literal('ok'),
    verdict: z.enum(['caught', 'missed']),
    not_powered: z.enum(['compile_failed', 'reduced_generate', 'few_properties', 'pre_fix_calls', 'fix_calls']).nullable(),
  }),
  Spend.extend({ status: z.literal('walled'), verdict: z.null(), not_powered: z.null() }),
])

type Run = z.infer<typeof Summary> & { date: string; rest: string }

const DATED = /^(\d{4}-\d{2}-\d{2})-(.+)$/

export const shift = (day: string, days: number): string => new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10)

export function benchRuns(db: Db): string | undefined {
  return setting(db, 'bench.runs')?.replace(/^~(?=\/|$)/, homedir())
}

function parsed(path: string): z.infer<typeof Summary> | null {
  try {
    return Summary.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data ?? null
  } catch (e) {
    if (e instanceof SyntaxError) return null
    throw e
  }
}

function line(r: Run): string {
  const t = r.tokens === null ? '-' : String(r.tokens.uncached + r.tokens.cache_write + r.tokens.cache_read + r.tokens.output)
  return `  ${r.date}\t${r.rest}\t${r.status}${r.status === 'ok' ? `\t${r.verdict}\t${r.not_powered ?? 'powered'}` : ''}` +
    `\t${t} tokens\t$${r.cash === null ? '-' : r.cash.toFixed(2)}\n`
}

function summaries(dir: string): { folder: string; summary: z.infer<typeof Summary> | null }[] {
  return readdirSync(dir).filter((n) => DATED.test(n) && existsSync(join(dir, n, 'summary.json'))).sort()
    .map((folder) => ({ folder, summary: parsed(join(dir, folder, 'summary.json')) }))
}

export function benchSection(dir: string | undefined): string {
  const read = dir !== undefined && existsSync(dir) ? summaries(dir) : []
  const unreadable = read.filter((r) => r.summary === null).map((r) => `  unreadable\t${r.folder}/summary.json\n`).join('')
  const runs = read.flatMap(({ folder, summary }) => summary === null ? [] : [{ date: folder.slice(0, 10), rest: folder.slice(11), ...summary }])
  const last = runs.at(-1)
  if (last === undefined) return 'bench: no run yet\n' + unreadable
  const since = shift(last.date, -6)
  const week = runs.filter((r) => r.date >= since)
  const cash = week.reduce((a, r) => a + (r.cash ?? 0), 0)
  return `bench: last run ${last.date}\n` + week.map(line).join('') + `  last 7 d\t${String(week.length)} run(s)\t$${cash.toFixed(2)}\n` + unreadable
}
