import type { Db } from '../store/index.ts'
import { addReading } from '../store/readings.ts'

export function clocked<T>(db: Db, plan: number, cause: string, run: () => T): T {
  const start = Date.now()
  const out = run()
  addReading(db, { at: new Date(start).toISOString(), reading: 'suite_local', cause, value: (Date.now() - start) / 1000, detail: `plan ${String(plan)}` })
  return out
}
