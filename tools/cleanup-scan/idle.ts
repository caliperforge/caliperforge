import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { manifest } from '../../checks/manifest.ts'
import { subdirs } from '../../checks/tree.ts'
import type { Db } from '../../store/index.ts'
import { metric } from '../../store/metrics.ts'

export interface Idle {
  kind: 'seat' | 'rail' | 'table'
  name: string
  last: string
  count: string
}

const NOTED = "instr(note, item.value || ': ') > 0"

export function idle(root: string, db: Db): Idle[] {
  const seats = subdirs(join(root, 'seats')).filter((s) => existsSync(join(root, 'seats', s, 'prompt.md')))
  return [
    ...stale(db, 'seat', `SELECT item.value AS name, (SELECT max(julianday(at)) FROM runs WHERE seat = item.value) AS day,
      (SELECT count(*) FROM runs WHERE seat = item.value) || ' runs' AS count FROM json_each(${literal(JSON.stringify(seats))}) AS item`),
    ...stale(db, 'rail', `SELECT item.value AS name, (SELECT max(day) FROM (SELECT julianday(at) AS day FROM refusals WHERE ${NOTED}
        UNION ALL SELECT julianday(at) FROM events WHERE plan IN (SELECT plan FROM verdicts WHERE rail_id = item.value))) AS day,
      (SELECT count(*) FROM verdicts WHERE rail_id = item.value) || ' verdicts, ' || (SELECT count(*) FROM refusals WHERE ${NOTED}) || ' refusals' AS count
      FROM json_each(${literal(JSON.stringify(manifest(root).rails))}) AS item`),
    ...tables(db),
  ]
}

function tables(db: Db): Idle[] {
  const names = metric(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name", '').rows.map(([n]) => String(n))
  const dated = names.flatMap((t) => {
    const columns = (db.pragma(`table_info("${t}")`) as { name: string }[]).map((c) => c.name).filter((c) => c === 'at' || c.endsWith('_at'))
    if (columns.length === 0) return []
    return [`SELECT ${literal(t)} AS name, (SELECT max(day) FROM (${columns.map((c) => `SELECT max(julianday("${c}")) AS day FROM "${t}"`).join(' UNION ALL ')})) AS day,
      (SELECT count(*) FROM "${t}") || ' rows' AS count`]
  })
  return dated.length === 0 ? [] : stale(db, 'table', dated.join(' UNION ALL '))
}

function stale(db: Db, kind: Idle['kind'], items: string): Idle[] {
  const sql = `SELECT name, coalesce(date(day), 'never'), count FROM (${items}) WHERE day IS NULL OR julianday('now') - day > 30`
  return metric(db, sql, '').rows.map(([name, last, count]) => ({ kind, name: String(name), last: String(last), count: String(count) }))
}

function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`
}
