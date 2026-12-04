import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Db } from './index.ts'

export interface HealthReading { at: string; reading: string; cause: string | null; value: number; detail: string | null }

export type Waited = (since: string, seconds: number) => void

export function addReading(db: Db, r: HealthReading): void {
  db.prepare('INSERT INTO health_readings (at, reading, cause, value, detail) VALUES (?, ?, ?, ?, ?)')
    .run(r.at, r.reading, r.cause, r.value, r.detail)
}

export function readingsSince(db: Db, reading: string, since: string): HealthReading[] {
  return db.prepare(`SELECT at, reading, cause, value, detail FROM health_readings
    WHERE reading = ? AND at >= ? ORDER BY at`).all(reading, since) as HealthReading[]
}

export const slotWait = (db: Db, cause: string, detail: string): Waited => (since, seconds) => {
  addReading(db, { at: since, reading: 'slot_wait', cause, value: seconds, detail })
}

/** `marker` holds the first refused try's time until the slot is taken, when `waited` hears the wait. */
export function waits(marker: string, taken: boolean, now: Date, waited?: Waited): boolean {
  if (!taken && !existsSync(marker)) {
    mkdirSync(dirname(marker), { recursive: true })
    writeFileSync(marker, now.toISOString())
  }
  if (taken && existsSync(marker)) {
    const since = readFileSync(marker, 'utf8')
    rmSync(marker)
    waited?.(since, Math.max(0, (now.getTime() - Date.parse(since)) / 1000))
  }
  return taken
}
