import { z } from 'zod'
import { gh, WINDOW, type Read } from '../cli/gh.ts'
import { ceoHead, headDigest } from '../store/approvals.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import { signedAt } from './folded.ts'
import { assembly, onto } from './home.ts'
import type { Outcome } from './kind.ts'
import type { Wire } from './push.ts'
import { cloned, FORK, git, srcDir } from './workspace.ts'

const Repo = z.object({ parent: z.object({ full_name: z.string() }).nullish() })

const Pulls = z.array(z.object({ html_url: z.string() }))

/** The open upstream pull requests whose head is `branch` on the checkout's fork. */
export function heads(dir: string, branch: string, read: Read = gh): string[] {
  const fork = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(git(dir, ['remote', 'get-url', 'origin']).trim())?.[1]
  if (fork === undefined) return []
  const parent = Repo.parse(read(['api', `repos/${fork}`])).parent?.full_name
  if (parent === undefined) return []
  return Pulls.parse(read(['api', `repos/${parent}/pulls?state=open&head=${FORK}:${branch}&per_page=${String(WINDOW)}`])).map((p) => p.html_url)
}

export function guard(db: Db, root: string, plan: number, dir: string, ref: string, wire: Wire): Outcome | null {
  const [source = '', target = source] = ref.replace(/^\+/, '').split(':')
  const branch = target.replace(/^refs\/heads\//, '')
  const urls = wire.heads?.(dir, branch) ?? []
  if (urls.length === 0) return null
  const sha = git(dir, ['rev-parse', `${source}^{commit}`]).trim()
  if (ceoHead(db, plan, headDigest(signedAt(root, plan, sha)))) return null
  return { outcome: 'needs_coo', spans: ['pr_head_guard'], note: `${branch} is the head of ${urls.join(', ')}; no ceo approval row for ${sha.slice(0, 12)}` }
}

/** Step 1: an internal ask whose `Base:` branch is a live upstream PR head waits for the ceo before any brief is written; a part of an outside plan meets `guard` at its landing instead. */
export function headed(db: Db, root: string, plan: PlanRow, wire: Wire): Outcome | null {
  if (assembly(db, plan) !== null) return null
  const branch = onto(db, root, plan)
  const dir = srcDir(root, plan.id)
  if (branch === 'main' || !cloned(dir)) return null
  const urls = wire.heads?.(dir, branch) ?? []
  return urls.length === 0 ? null : { outcome: 'needs_ceo', spans: ['pr_head_guard'], note: `${branch} is the head of ${urls.join(', ')}; an internal ask does not land on it without the ceo` }
}
