import { existsSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { CARRY, FORK, git, maybe, planDir, put, tried, type Checkout } from './workspace.ts'

/** A split parent's builder diff, which its first part that is not a measure part is cut with. */
export const PARENT = 'parent.diff'

/** A fresh cut of `branch` at `head`, with the split parent's diff applied unless a recut carries the plan's own. */
export function cut(root: string, plan: number, dir: string, branch: string, head: string): void {
  git(dir, ['checkout', '-B', branch, head])
  if (maybe(root, plan, PARENT) !== null && maybe(root, plan, CARRY) === null) applied(dir, join(planDir(root, plan), PARENT))
  put(root, plan, 'base.sha', `${head}\n`)
}

/**
 * Only never-initialised submodules (`-`) the plan's `issue.md` or `rulings.md` names, or whose `.gitmodules` url is a caliperforge repo on github, or any on a checkout whose upstream is a caliperforge repo, first level, shallow: a plain update moves a builder's pinned submodule back to the index's commit.
 * `status` fails on a gitlink with no `.gitmodules` url, which no update could fetch either.
 */
export function fill(dir: string): void {
  const named = new Set(['issue.md', 'rulings.md'].map((name) => join(dirname(dir), name)).filter((path) => existsSync(path))
    .flatMap((path) => readFileSync(path, 'utf8').split(/[^\w./-]+/).map((token) => token.replace(/[./]+$/, ''))))
  const empty = (tried(dir, ['submodule', 'status']) ?? '').split('\n').filter((line) => line.startsWith('-'))
  const ours = new Set(empty.length === 0 ? [] : readFileSync(join(dir, '.gitmodules'), 'utf8').split(/^\s*\[submodule\b/m).flatMap((block) => {
    const path = /^\s*path\s*=\s*(.+?)\s*$/m.exec(block)?.[1]
    return path !== undefined && /^\s*url\s*=\s*(.+?)\s*$/m.exec(block)?.[1]?.startsWith(`https://github.com/${FORK}/`) === true ? [path] : []
  }))
  const upstream = empty.length === 0 ? undefined : tried(dir, ['config', 'remote.upstream.url'])?.trim()
  const own = upstream !== undefined && basename(dirname(upstream)) === FORK
  for (const path of empty.map((line) => line.slice(line.indexOf(' ') + 1)).filter((path) => own || named.has(path) || ours.has(path))) {
    try {
      git(dir, ['submodule', 'update', '--init', '--depth', '1', '--', path])
    } catch (error) {
      throw new Error(`submodule ${path} does not fetch: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
  }
}

export function filled(out: Checkout): Checkout {
  fill(out.dir)
  return out
}

/** A throw removes `dir`, as `prBranch` does: a clone left on bare `main` would be reused on the next tick. */
function applied(dir: string, patch: string): void {
  try {
    git(dir, ['apply', patch])
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`${PARENT} does not apply: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}
