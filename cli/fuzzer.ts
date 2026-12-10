import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { shift } from '../sequencer/weekly.ts'
import { setting } from '../store/drift.ts'
import type { Db } from '../store/index.ts'

const Spend = z.object({ tokens: z.int(), usd: z.number() })

type Spend = z.infer<typeof Spend>

const Summary = z.object({
  stages: z.array(Spend.extend({
    stage: z.enum(['install', 'ours', 'ours-blind', 'solana-fuzz']),
    start: z.string(),
    end: z.string(),
    status: z.enum(['done', 'stopped_wall', 'stopped_ceiling', 'stopped_kill', 'failed']),
    rows: z.int(),
    covered: z.array(z.string()),
  })),
  targeted: z.array(z.object({ target: z.string(), gate: z.string().nullable(), error: z.string().nullable() })),
  total: Spend,
})

type Summary = z.infer<typeof Summary>

const BOARD = /^board-\d{4}-\d{2}-\d{2}$/

export function runsDir(db: Db): string {
  return (setting(db, 'fuzzer.runs') ?? '~/cf_work/board/solana/runs').replace(/^~(?=\/|$)/, homedir())
}

const spent = (s: Spend): string => `${String(s.tokens)} tokens\t$${s.usd.toFixed(2)}`

function parsed(path: string): Summary | null {
  try {
    return Summary.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data ?? null
  } catch (e) {
    if (e instanceof SyntaxError) return null
    throw e
  }
}

export function fuzzerSection(dir: string, now: Date): string {
  const folders = existsSync(dir) ? readdirSync(dir).filter((n) => BOARD.test(n) && existsSync(join(dir, n, 'summary.json'))).sort() : []
  const read = folders.map((folder) => ({ folder, date: folder.slice('board-'.length), summary: parsed(join(dir, folder, 'summary.json')) }))
  const unreadable = read.filter((r) => r.summary === null).map((r) => `  unreadable\t${r.folder}/summary.json\n`).join('')
  const boards = read.flatMap(({ date, summary }) => summary === null ? [] : [{ date, ...summary }])
  const last = boards.at(-1)
  if (last === undefined) return 'fuzzer: no board yet\n' + unreadable
  const since = shift(now.toISOString().slice(0, 10), -6)
  const week = boards.filter((b) => b.date >= since)
  const total = week.reduce((a, { total: t }) => ({ tokens: a.tokens + t.tokens, usd: a.usd + t.usd }), { tokens: 0, usd: 0 })
  return `fuzzer: last board ${last.date}\n` +
    last.stages.map((s) => `  ${s.stage}\t${s.status}\t${String(s.covered.length)} targets\t${String(s.rows)} rows\t${spent(s)}\n`).join('') +
    last.targeted.map((t) => `  ${t.target}\tgate ${t.gate ?? 'none'}${t.error === null ? '' : `\t${t.error}`}\n`).join('') +
    `  board\ttotal\t${spent(last.total)}\n  last 7 d\t${String(week.length)} board(s)\t${spent(total)}\n` + unreadable
}
