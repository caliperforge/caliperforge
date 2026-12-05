import type { Db } from './index.ts'

/** The plans whose state has ended. */
export function over(db: Db): number[] {
  return (db.prepare("SELECT id FROM plans WHERE state IN ('done', 'refused', 'halted')").all() as { id: number }[])
    .map((row) => row.id)
}
