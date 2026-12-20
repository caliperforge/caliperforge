import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { lastOf } from '../store/last.ts'
import { cause, firstLine } from './unpolled.ts'

export const OFF = ': issues are turned off'

export function unlisted(repo: string, error: unknown): string {
  return cause(error).includes('has disabled issues') ? `${repo}${OFF}` : `${repo}: ${firstLine(error)}`
}

export function relisted(db: Db, repo: string): void {
  if (lastOf(db, 'intake', repo)?.kind !== 'swallowed') return
  logged(db, { plan: null, kind: 'back', actor: 'intake', outcome: 'pass', message: repo, pointer: repo, run: null })
}
