import { logged, pointers } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { limits, readingsSince } from '../store/readings.ts'
import { SELF } from './workspace.ts'

type File = (repo: string, title: string, body: string, labels: string[]) => string

export function breached(db: Db, now: Date, file: File): string[] {
  const day = now.toISOString().slice(0, 10)
  const seen = pointers(db, 'health_limit')
  return limits(db).flatMap((limit) => {
    const past = readingsSince(db, limit.reading, day).filter((r) => r.value > limit.value)
    return [...Map.groupBy(past, (r) => r.cause ?? limit.reading)].flatMap(([cause, rows]) => {
      const key = `${limit.reading}:${cause}:${day}`
      if (seen.includes(key)) return []
      const worst = rows.reduce((a, b) => b.value > a.value ? b : a)
      const body = [`**What:** ${limit.reading} (${cause}) went past its limit ${String(rows.length)} times on ${day}, worst ${String(worst.value)} against ${String(limit.value)}; worst detail: ${worst.detail ?? 'none'}`,
        `**Why:** the limit ${String(limit.value)} was set from ${limit.evidence}`,
        `**When it ends:** no ${limit.reading} reading from ${cause} goes past ${String(limit.value)} in a day`, ''].join('\n')
      const url = file(SELF, `Machine health: ${limit.reading} (${cause}) past its limit on ${day}`, body, ['lane:machine', 'P1'])
      logged(db, { plan: null, kind: 'health_limit', actor: 'tick', outcome: 'pass', message: url, pointer: key, run: null })
      return [url]
    })
  })
}
