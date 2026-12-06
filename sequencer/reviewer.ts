import { parse } from '../rails/diff.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import { at } from '../templates/pr-path.ts'
import { homeOf } from './home.ts'
import { languageFor, languageOfPath, TEST } from './route.ts'
import { staffed } from './staffing.ts'
import { diffOf, srcDir } from './workspace.ts'

/** Step 4's key: the language of more than half the diff's non-test changed lines when step 4 seats it, else `key`. */
export function reviewedIn(root: string, diff: string, repo: string, key: string | null): string | null {
  const tally = new Map<string, number>()
  let total = 0
  for (const file of parse(diff).filter((f) => !TEST.test(f.path))) {
    const lines = file.added.length + file.removed.length
    const language = languageOfPath(file.path, repo)
    total += lines
    if (language !== null) tally.set(language, (tally.get(language) ?? 0) + lines)
  }
  const top = [...tally].find(([, n]) => n * 2 > total)?.[0]
  return top !== undefined && staffed(root, 'pr_path', 4, top) !== null ? top : key
}

/** The language a plan's step is staffed by: step 4 of a pr_path plan goes by its diff. */
export function staffedBy(db: Db, root: string, plan: PlanRow, step: number): string | null {
  const key = languageFor(db, plan, srcDir(root, plan.id))
  if (plan.template !== 'pr_path' || at(step).verdict_gate !== 'review') return key
  return reviewedIn(root, diffOf(root, plan.id), homeOf(plan), key)
}

export function staffedOn(db: Db, root: string, plan: PlanRow, step: number): string | undefined {
  if (plan.template !== 'pr_path' && plan.template !== 'comms') return undefined
  return staffed(root, plan.template, step, plan.template === 'pr_path' ? staffedBy(db, root, plan, step) : null)?.seat
}
