import { createHash } from 'node:crypto'
import { carried } from '../rails/completion-audit/index.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import type { Profile } from '../store/profile.ts'
import { forkedAs } from './forked.ts'
import { listed } from './listed.ts'
import { messageOf, title } from './push.ts'
import { clean, subjectOf } from './shape.ts'
import { git, maybe, PR_HEAD, put, srcDir, tried } from './workspace.ts'

export function signedAt(root: string, plan: number, sha: string): string {
  const [folded, signed] = (maybe(root, plan, PR_HEAD) ?? '').trim().split(' ')
  return folded === sha && signed !== undefined ? signed : sha
}

export function bind(root: string, plan: number, folded: string, signed: string): void {
  put(root, plan, PR_HEAD, `${folded} ${signed}\n`)
}

/** The PR title's type and scope over the hand-back's `summary:`, then the done G rows listed at the fork branch's head; else `messageOf`, logged once per hand-back. */
export function roundMessage(db: Db, root: string, plan: number, rules: Profile | null = null): string {
  const handback = maybe(root, plan, 'step-2.handback.md') ?? ''
  const rows = carried(handback)
  const done = typeof rows === 'string' ? [] : [...rows].filter(([id, row]) => /^G\d+$/.test(id) && row.status === 'done' && (row.pointer?.trim() ?? '') !== '').map(([id]) => id)
  if (done.length === 0) return fellBack(db, root, plan, 'no done G row in step-2.handback.md', rules)
  const dir = srcDir(root, plan)
  const branch = forkedAs(root, plan, git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim())
  const head = tried(dir, ['ls-remote', 'origin', `refs/heads/${branch}`])?.split('\t')[0] ?? ''
  const ids = done.filter((id) => listed(root, plan, head).some((f) => f.id === id))
  if (ids.length === 0) return fellBack(db, root, plan, `no done G row listed at ${head.slice(0, 12)}`, rules)
  const summary = [...handback.matchAll(/^summary:(.*)$/gm)].at(-1)?.[1]?.trim() ?? ''
  if (summary === '') return fellBack(db, root, plan, 'no summary: line in step-2.handback.md', rules)
  const [first = '', ...rest] = summary.split(/\.(?= |$)/)
  const type = /^[a-z]+(?:\([^)]+\))?!?:/.exec(title(root, plan))?.[0]
  return [subjectOf(type === undefined ? first : `${type} ${first}`, rules), clean(rest.join('.'), rules), `Greptile: ${ids.join(', ')}`,
    rules?.ai_trailer === true ? rules.trailer ?? '' : ''].filter((p) => p !== '').join('\n\n')
}

function fellBack(db: Db, root: string, plan: number, message: string, rules: Profile | null): string {
  const digest = createHash('sha256').update(maybe(root, plan, 'step-2.handback.md') ?? '').digest('hex')
  if (maybe(root, plan, 'message.fallback') !== digest) {
    put(root, plan, 'message.fallback', digest)
    logged(db, { plan, kind: 'push.message_fallback', actor: 'push', outcome: 'pass', message, pointer: digest, run: null })
  }
  return messageOf(root, plan, rules)
}
