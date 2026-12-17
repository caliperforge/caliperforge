import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { files } from './brief.ts'
import type { Outcome } from './kind.ts'

/** The kernel removes only the hand-back's `## Deleted` rows, so a `(deleted)` row the tree still holds was never named there. */
export function undeleted(src: string, brief: string): Outcome | null {
  const kept = files(brief).filter((f) => f.deleted === true && existsSync(join(src, f.path))).map((f) => f.path)
  return kept.length === 0 ? null : { outcome: 'refuse', spans: kept, note: `deleted: ${kept.join(', ')} marked (deleted) in the brief and still in the tree; name each under ## Deleted in the hand-back` }
}
