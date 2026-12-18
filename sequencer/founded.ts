import type { Db } from '../store/index.ts'
import { partsOf } from '../store/parts.ts'
import { planById, type PlanRow } from '../store/plans.ts'
import { assembly, onto } from './home.ts'
import { landed, seeded } from './landed.ts'
import type { Wire } from './push.ts'
import { git, MAIN, pinned, put, recut, srcDir, tried } from './workspace.ts'

/** The commit an outside parent's ask names by its `Base:` line, its branch fetched from upstream into `src`; null for no line. */
export function foundation(db: Db, root: string, parent: PlanRow, src: string): string | null {
  const sha = pinned(root, parent.id, src)
  if (sha !== null) return sha
  const branch = onto(db, root, parent)
  if (branch === 'main') return null
  const ref = `refs/remotes/upstream/${branch}`
  git(src, ['fetch', '--no-tags', 'upstream', `+refs/heads/${branch}:${ref}`])
  return git(src, ['rev-parse', ref]).trim()
}

/** An outside plan about to split writes its foundation, when its ask names one, to the `base.sha` its `asm/<id>` is then seeded at. */
export function laid(db: Db, root: string, plan: PlanRow, wire: Wire): void {
  const sha = foundation(db, root, plan, srcDir(root, plan.id))
  if (sha !== null) put(root, plan.id, 'base.sha', `${sha}\n`)
  seeded(db, root, plan, wire)
}

/** A part whose HEAD lacks its parent's foundation, while no part has landed on `asm/<parent>`, moves that branch to it unless a sibling has, and is cut again; the sha, or null. */
export function founded(db: Db, root: string, plan: PlanRow, wire: Wire): string | null {
  const home = assembly(db, plan)
  if (home === null) return null
  const parent = planById(db, Number(home.branch.slice('asm/'.length)))
  if (partsOf(db, parent.id).some((p) => landed(db, p.plan))) return null
  const src = srcDir(root, plan.id)
  const sha = foundation(db, root, parent, src)
  if (sha === null || tried(src, ['merge-base', '--is-ancestor', sha, 'HEAD']) !== null) return null
  if (tried(src, ['merge-base', '--is-ancestor', sha, MAIN]) === null) wire.send(src, `+${sha}:refs/heads/${home.branch}`)
  put(root, parent.id, 'base.sha', `${sha}\n`)
  recut(root, plan.id)
  return sha
}
