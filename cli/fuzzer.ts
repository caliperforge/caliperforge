import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { shift } from '../sequencer/weekly.ts'
import { setting } from '../store/drift.ts'
import type { Db } from '../store/index.ts'

const Sum = z.object({ targets: z.int(), rows: z.int(), tokens: z.int(), usd: z.number() })

type Sum = z.infer<typeof Sum>

const Summary = z.object({
  date: z.iso.date(),
  stages: z.array(Sum.extend({
    stage: z.enum(['install', 'ours', 'ours-blind', 'solana-fuzz']),
    start: z.string(),
    end: z.string(),
    status: z.enum(['done', 'stopped_wall', 'stopped_ceiling', 'stopped_kill', 'failed']),
    error: z.string().nullable(),
  })),
  totals: Sum,
})

type Summary = z.infer<typeof Summary>

export function runsDir(db: Db): string {
  return (setting(db, 'fuzzer.runs') ?? '~/cf_work/fuzz-rig-board/runs').replace(/^~(?=\/|$)/, homedir())
}

const fields = (s: Sum): string => `${String(s.targets)} targets\t${String(s.rows)} rows\t${String(s.tokens)} tokens\t$${s.usd.toFixed(2)}`

function parsed(path: string): Summary | null {
  try {
    return Summary.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data ?? null
  } catch (e) {
    if (e instanceof SyntaxError) return null
    throw e
  }
}

export function fuzzerSection(dir: string, now: Date): string {
  const folders = existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith('board-') && existsSync(join(dir, n, 'summary.json'))).sort() : []
  const read = folders.map((folder) => ({ folder, summary: parsed(join(dir, folder, 'summary.json')) }))
  const unreadable = read.filter((r) => r.summary === null).map((r) => `  unreadable\t${r.folder}/summary.json\n`).join('')
  const boards = read.flatMap((r) => r.summary ?? [])
  const last = boards.reduce<Summary | null>((a, b) => a === null || b.date >= a.date ? b : a, null)
  if (last === null) return 'fuzzer: no board yet\n' + unreadable
  const since = shift(now.toISOString().slice(0, 10), -6)
  const week = boards.filter((b) => b.date >= since)
  const total = week.reduce((a, { totals: t }) => ({ targets: a.targets + t.targets, rows: a.rows + t.rows, tokens: a.tokens + t.tokens, usd: a.usd + t.usd }),
    { targets: 0, rows: 0, tokens: 0, usd: 0 })
  return `fuzzer: last board ${last.date}\n` +
    last.stages.map((s) => `  ${s.stage}\t${s.status}\t${fields(s)}${s.status === 'done' ? '' : `\t${s.error ?? 'no error line'}`}\n`).join('') +
    `  board\ttotal\t${fields(last.totals)}\n  last 7 d\t${String(week.length)} board(s)\t${fields(total)}\n` + unreadable
}
