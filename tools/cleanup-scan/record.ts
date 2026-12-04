import Database from 'better-sqlite3'
import { appendFileSync } from 'node:fs'

export function record(log: string): () => void {
  const prepare = Reflect.get(Database.prototype, 'prepare') as (this: Database.Database, sql: string) => Database.Statement
  Reflect.set(Database.prototype, 'prepare', function (this: Database.Database, sql: string): Database.Statement {
    appendFileSync(log, `${JSON.stringify(sql)}\n`)
    return Reflect.apply(prepare, this, [sql])
  })
  return () => {
    Reflect.set(Database.prototype, 'prepare', prepare)
  }
}

if (process.env.CF_PLANS_LOG !== undefined) record(process.env.CF_PLANS_LOG)
