import { digestOf } from '../store/approvals.ts'
import { logged, pointers } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { advance, planById, type Holder } from '../store/plans.ts'
import { addRail, verdictRows } from '../store/verdict.ts'
import { wide, WIDE } from './brief.ts'
import { diffOf, headSha, maybe, put, srcDir } from './workspace.ts'

export const WAIVED = 'greptile.waived'

export function waived(root: string, plan: number, sha: string): string | null {
  const line = (maybe(root, plan, WAIVED) ?? '').split('\n').findLast((l) => l.split(' ')[0] === sha)
  if (line === undefined) return null
  const [, by, ...why] = line.split(' ')
  return `waived at ${sha.slice(0, 12)} by ${by ?? ''}: ${why.join(' ')}`
}

/** Days without a Greptile post on the fork after which a head is passed without a score once its GRADING window ends. */
export const SILENT = 14

/** `last` is the fork's newest Greptile post, null when none is in reach, undefined when nothing read it. */
export function silent(db: Db, plan: number, fork: string, at: string, last: string | null | undefined): string | null {
  if (last === undefined || (last !== null && !(Date.now() - Date.parse(last) > SILENT * 86_400_000))) return null
  if (!pointers(db, 'greptile.silent').includes(at)) {
    logged(db, { plan, kind: 'greptile.silent', actor: 'ready', outcome: 'pass', message: fork, pointer: at, run: null })
  }
  return `; no Greptile score: Greptile silent on ${fork} since ${last?.slice(0, 10) ?? 'before its newest 100 comments'}`
}

export function waive(db: Db, root: string, plan: number, by: Holder, why: string): string {
  if (why.trim() === '' || why.includes('\n')) throw new Error('--why takes one non-empty line')
  const sha = headSha(srcDir(root, plan))
  put(root, plan, WAIVED, `${maybe(root, plan, WAIVED) ?? ''}${sha} ${by} ${why}\n`)
  logged(db, { plan, kind: WAIVED, actor: by, outcome: 'pass', message: why, pointer: sha, run: null })
  return sha
}

const RAILS = 'rails.waived'

export const WAIVABLE: readonly string[] = ['completion-audit', 'tight', 'test-weakened', 'identifiers', 'checks']

export function waiveRail(db: Db, root: string, plan: number, rail: string, by: Holder, why: string, evidence: string): string {
  if (rail === 'secret-scan' || rail === 'authority') throw new Error(`${rail} is never waived`)
  if (!WAIVABLE.includes(rail)) throw new Error(`<rail> takes ${WAIVABLE.join(', ')}, not ${rail}`)
  if (why.trim() === '' || why.includes('\n')) throw new Error('--why takes one non-empty line')
  if (evidence === '' || /\s/.test(evidence)) throw new Error('--evidence takes one pointer without whitespace')
  if ((verdictRows(db, plan).findLast((v) => v.rail_id === rail)?.outcome ?? 'pass') === 'pass') throw new Error(`plan ${String(plan)} has no ${rail} refusal to waive`)
  const head = digestOf(diffOf(root, plan))
  put(root, plan, RAILS, `${maybe(root, plan, RAILS) ?? ''}${head} ${rail} ${by} ${evidence} ${why}\n`)
  addRail(db, 'pre_review', 3, plan, rail, { outcome: 'pass', subject_digest: head, spans: [], origin_kind: 'ruling', origin_ref: evidence, message: `waived by ${by}: ${why}`, defect_class: null }, 0)
  logged(db, { plan, kind: 'rail.waived', actor: by, outcome: 'pass', message: `${rail}: ${why}`, pointer: evidence, run: null })
  advance(db, planById(db, plan), 3)
  return head
}

const BRIEF_WIDE = 'brief.wide'

/** A step 1 plan has no diff yet, so the waiver keys on the refused brief. */
export function waiveWide(db: Db, root: string, plan: number, by: string, why: string): void {
  if (why.trim() === '' || why.includes('\n')) throw new Error('--why takes one non-empty line')
  const head = digestOf(maybe(root, plan, 'brief.refused.md') ?? '')
  put(root, plan, RAILS, `${maybe(root, plan, RAILS) ?? ''}${head} ${BRIEF_WIDE} ${by} brief.refused.md ${why}\n`)
  logged(db, { plan, kind: 'rail.waived', actor: by, outcome: 'pass', message: `${BRIEF_WIDE}: ${why}`, pointer: 'brief.refused.md', run: null })
}

export function wideWaived(root: string, plan: number): boolean {
  return (maybe(root, plan, RAILS) ?? '').split('\n').some((l) => l.split(' ')[1] === BRIEF_WIDE)
}

/** Only the ask's own text counts: a part carrying a wide parent's ticket told to split again would loop. */
export function wideAsk(root: string, plan: number, ask: string): string {
  if (wideWaived(root, plan)) return ''
  const lines = ask.split('\n')
  const parent = lines.findIndex((l) => l === '## Parent ticket' || l === '## Parent comments')
  const width = wide((parent === -1 ? lines : lines.slice(0, parent)).join('\n'))
  if (width === null) return ''
  return `\n\n# More than one job\n\nThe ask names ${String(width)} files besides tests under \`## Files\`; past ${String(WIDE)} it is more than one job: answer with the split fence and write no brief.\n`
}

export function waivers(root: string, plan: number, head: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const line of (maybe(root, plan, RAILS) ?? '').split('\n')) {
    const [at, rail = '', by = '', evidence = '', ...why] = line.split(' ')
    if (at === head && WAIVABLE.includes(rail)) found.set(rail, `waived at ${head.slice(0, 12)} by ${by}: ${why.join(' ')} (evidence ${evidence})`)
  }
  return found
}

export function railWaivers(root: string, plan: number): string[] {
  const found = [...waivers(root, plan, digestOf(diffOf(root, plan)))].map(([rail, text]) => `${rail} ${text}`)
  return found.length === 0 ? [] : [`- Waived rails: ${found.join('; ')}`]
}
