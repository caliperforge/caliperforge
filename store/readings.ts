import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Db } from './index.ts'

export interface HealthReading { at: string; reading: string; cause: string | null; value: number; detail: string | null }

export type Waited = (since: string, seconds: number) => void

export function addReading(db: Db, r: HealthReading): void {
  db.prepare('INSERT INTO health_readings (at, reading, cause, value, detail) VALUES (?, ?, ?, ?, ?)')
    .run(r.at, r.reading, r.cause, r.value, r.detail)
}

export function spell(db: Db): { started: string; lowest: number } | undefined {
  return db.prepare('SELECT started, lowest FROM memory_spells WHERE ended IS NULL').get() as { started: string; lowest: number } | undefined
}

export function lastSpell(db: Db): { started: string; ended: string | null; lowest: number } | undefined {
  return db.prepare('SELECT started, ended, lowest FROM memory_spells ORDER BY started DESC LIMIT 1').get() as
    { started: string; ended: string | null; lowest: number } | undefined
}

export function addSpell(db: Db, started: string, lowest: number): void {
  db.prepare('INSERT INTO memory_spells (started, lowest) VALUES (?, ?)').run(started, lowest)
}

export function keepSpell(db: Db, started: string, lowest: number, ended: string | null): void {
  db.prepare('UPDATE memory_spells SET lowest = min(lowest, ?), ended = ? WHERE started = ?').run(lowest, ended, started)
}

export function diskSpell(db: Db): { started: string } | undefined {
  return db.prepare('SELECT started FROM disk_spells WHERE ended IS NULL').get() as { started: string } | undefined
}

export function addDiskSpell(db: Db, started: string): void {
  db.prepare('INSERT INTO disk_spells (started) VALUES (?)').run(started)
}

export function endDiskSpell(db: Db, started: string, ended: string): void {
  db.prepare('UPDATE disk_spells SET ended = ? WHERE started = ?').run(ended, started)
}

export function readingsSince(db: Db, reading: string, since: string): HealthReading[] {
  return db.prepare(`SELECT at, reading, cause, value, detail FROM health_readings
    WHERE reading = ? AND at >= ? ORDER BY at`).all(reading, since) as HealthReading[]
}

export interface Limit { reading: string; value: number; evidence: string }

const LIMIT = 'health.limit.'

export function setLimit(db: Db, reading: string, value: number, evidence: string, at: string): void {
  if (!Number.isFinite(value) || value < 0) throw new Error(`limit for ${reading} must be a number at least 0, not ${String(value)}`)
  db.prepare(`INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at) VALUES (?, ?, 'ceo', 'ruling', ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, origin_ref = excluded.origin_ref, set_at = excluded.set_at`)
    .run(`${LIMIT}${reading}`, String(value), evidence, at)
}

export function limits(db: Db): Limit[] {
  const rows = db.prepare('SELECT key, value, origin_ref FROM settings WHERE key GLOB ? ORDER BY key')
    .all(`${LIMIT}*`) as { key: string; value: string; origin_ref: string }[]
  return rows.map((r) => ({ reading: r.key.slice(LIMIT.length), value: Number(r.value), evidence: r.origin_ref }))
}

export interface Hourly { hour: string; reading: string; cause: string | null; n: number; seconds: number; longest: number }

export function hourly(db: Db, since: string): Hourly[] {
  return db.prepare(`SELECT substr(at, 1, 13) AS hour, reading, cause, count(*) AS n, sum(value) AS seconds, max(value) AS longest
    FROM health_readings WHERE at >= ? GROUP BY hour, reading, cause ORDER BY hour, reading, cause`).all(since) as Hourly[]
}

export function biggest(db: Db): { name: string; rows: number }[] {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[]
  return names.map((name) => ({ name, rows: Number(db.prepare(`SELECT count(*) FROM "${name}"`).pluck().get()) }))
    .sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name)).slice(0, 5)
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
