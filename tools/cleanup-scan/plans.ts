import Database from 'better-sqlite3'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface Plan { kind: 'scan' | 'update'; table: string; rows: number; ms: number; sql: string }

type Params = (null | Record<string, null>)[]

interface Timed { details: string[]; ms: number }

const ROWS = 1000

const UPDATE = /^\s*UPDATE\s+(?:OR\s+\w+\s+)?"?(\w+)"?\s+SET\s/i

export function plans(path: string, statements: string[]): { listed: Plan[]; skipped: number } {
  const file = join(mkdtempSync(join(tmpdir(), 'cleanup-plans-')), 'copy.db')
  const source = new Database(path, { readonly: true, fileMustExist: true })
  try {
    source.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`)
  } finally {
    source.close()
  }
  const copy = new Database(file)
  try {
    const tables = new Set(copy.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).pluck().all() as string[])
    const rows = (table: string) => copy.prepare(`SELECT count(*) FROM "${table}"`).pluck().get() as number
    const listed: Plan[] = []
    let skipped = 0
    for (const sql of new Set(statements)) {
      const run = timed(copy, sql)
      if (run === undefined) skipped += 1
      else listed.push(...scans(sql, run, tables, rows), ...updates(sql, run, rows))
    }
    return { listed, skipped }
  } finally {
    copy.close()
  }
}

function timed(copy: Database.Database, sql: string): Timed | undefined {
  try {
    const params = paramsOf(sql)
    const statement = copy.prepare(sql)
    const details = (copy.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail)
    copy.exec('BEGIN')
    const start = performance.now()
    try {
      if (statement.reader) statement.all(...params)
      else statement.run(...params)
    } finally {
      copy.exec('ROLLBACK')
    }
    return { details, ms: performance.now() - start }
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return undefined
  }
}

function paramsOf(sql: string): Params {
  const bare = sql.replace(/'[^']*'/g, '')
  const named = [...new Set(bare.match(/@\w+/g))].map((name): [string, null] => [name.slice(1), null])
  const anonymous: Params = (bare.match(/\?/g) ?? []).map(() => null)
  return named.length === 0 ? anonymous : [...anonymous, Object.fromEntries(named)]
}

function scans(sql: string, run: Timed, tables: Set<string>, rows: (table: string) => number): Plan[] {
  const names = run.details.flatMap((d) => /^SCAN (\w+)/.exec(d)?.[1] ?? [])
  const scanned = new Set(names.flatMap((name) => (tables.has(name) ? name : aliased(sql, name, tables) ?? [])))
  return [...scanned].map((table) => ({ kind: 'scan' as const, table, rows: rows(table), ms: run.ms, sql }))
    .filter((p) => p.rows > ROWS)
}

function aliased(sql: string, alias: string, tables: Set<string>): string | undefined {
  return [...sql.matchAll(new RegExp(`\\b(\\w+)\\s+(?:AS\\s+)?${alias}\\b`, 'gi'))].map((m) => m[1] ?? '').find((t) => tables.has(t))
}

function updates(sql: string, run: Timed, rows: (table: string) => number): Plan[] {
  const bare = sql.replace(/'[^']*'/g, blank)
  const flat = flattened(bare)
  const head = UPDATE.exec(flat)
  if (head?.[1] === undefined) return []
  const at = (re: RegExp) => {
    const i = flat.slice(head[0].length).search(re)
    return i < 0 ? flat.length : head[0].length + i
  }
  const columns = flat.slice(head[0].length, at(/\b(FROM|WHERE|RETURNING)\b/i)).split(',').flatMap((a) => /^\s*"?(\w+)/.exec(a)?.[1] ?? [])
  const guard = bare.slice(at(/\bWHERE\b/i), at(/\bRETURNING\b/i)).replace(/@\w+/g, '')
  if (columns.some((c) => new RegExp(`\\b${c}\\b`, 'i').test(guard))) return []
  return [{ kind: 'update', table: head[1], rows: rows(head[1]), ms: run.ms, sql }]
}

function flattened(text: string): string {
  const next = text.replace(/\([^()]*\)/g, blank)
  return next === text ? text : flattened(next)
}

function blank(text: string): string {
  return ' '.repeat(text.length)
}
