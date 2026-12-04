import type { Db } from './index.ts'

export interface HealthReading { at: string; reading: string; cause: string | null; value: number; detail: string | null }

export function addReading(db: Db, r: HealthReading): void {
  db.prepare('INSERT INTO health_readings (at, reading, cause, value, detail) VALUES (?, ?, ?, ?, ?)')
    .run(r.at, r.reading, r.cause, r.value, r.detail)
}

export function readingsSince(db: Db, reading: string, since: string): HealthReading[] {
  return db.prepare(`SELECT at, reading, cause, value, detail FROM health_readings
    WHERE reading = ? AND at >= ? ORDER BY at`).all(reading, since) as HealthReading[]
}
