import { z } from 'zod'
import type { Gh } from '../rails/ci-green/index.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import type { PlanRow } from '../store/plans.ts'
import { assembly, onto } from './home.ts'
import type { Outcome } from './kind.ts'
import { cloned, COMMITTER, committed, fetchMain, get, git, gitBase, headSha, maybe, planDir, put, remote, srcDir, tried, unmerged } from './workspace.ts'

/** The branch a plan is cut from once a `Base:` branch gone upstream, whose pull request merged, has moved it onto main; or the hold a conflicting move asks for. */
export function outgrown(db: Db, root: string, plan: PlanRow, repo: string, gh: Gh): string | Outcome {
  const from = onto(db, root, plan)
  if (from === 'main' || assembly(db, plan) !== null || maybe(root, plan.id, 'base.sha') === null || !cloned(srcDir(root, plan.id))) return from
  if (tried(planDir(root, plan.id), ['ls-remote', '--heads', remote(gitBase(root), repo), `refs/heads/${from}`]) !== '') return from
  const merged = z.array(z.object({ number: z.int() })).parse(JSON.parse(gh(['pr', 'list', '--repo', repo, '--head', from, '--state', 'merged', '--json', 'number'])))
  if (merged.length === 0) return from
  const moved = replant(root, plan.id, from)
  if ('paths' in moved) {
    return { outcome: 'needs_coo', spans: moved.paths, note: `${from} merged and was deleted; its commits conflict with main at ${moved.main.slice(0, 12)} in ${moved.paths.join(', ')}; held for the COO` }
  }
  logged(db, { plan: plan.id, kind: 'base_moved', actor: 'workspace', outcome: 'pass', message: `${from} at ${moved.old} merged and was deleted; moved onto main at ${moved.main}`, pointer: 'main', run: null })
  return 'main'
}

/** The plan's own commits picked onto upstream's default branch, its `Base:` lines rewritten to it; on a conflict the clone is put back on `from` and the paths returned. */
function replant(root: string, plan: number, from: string): { old: string; main: string } | { paths: string[]; main: string } {
  committed(root, plan)
  const dir = srcDir(root, plan)
  const old = get(root, plan, 'base.sha').trim(), head = headSha(dir), branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()
  const picks = git(dir, ['rev-list', '--reverse', '--no-merges', `${old}..HEAD`]).split('\n').filter((sha) => sha !== '')
  let main = ''
  try {
    git(dir, ['config', '--unset', 'cf.base'])
    main = fetchMain(dir)
    git(dir, ['checkout', '-q', '-B', branch, main])
    if (picks.length > 0) git(dir, [...COMMITTER, 'cherry-pick', ...picks])
  } catch (error) {
    const paths = unmerged(dir)
    tried(dir, ['cherry-pick', '--abort'])
    git(dir, ['checkout', '-q', '-B', branch, head])
    git(dir, ['config', 'cf.base', from])
    if (paths.length === 0) throw error
    return { paths, main }
  }
  put(root, plan, 'base.sha', `${main}\n`)
  const line = new RegExp(`^(Base:|\\*\\*Base:\\*\\*) ${from.replaceAll('.', '\\.')}(?: at [0-9a-f]{7,40})?$`, 'm')
  for (const name of ['ask.md', 'issue.md']) {
    const text = maybe(root, plan, name)
    if (text !== null) put(root, plan, name, text.replace(line, `$1 main at ${main}`))
  }
  return { old, main }
}
