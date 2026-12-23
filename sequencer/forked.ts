import type { Db } from '../store/index.ts'
import { opened } from '../store/ready.ts'
import type { Wire } from './push.ts'
import { git, maybe, put, srcDir } from './workspace.ts'

/** The fork branch the pull request opens from, saved when our fork already held the plan's branch before any pull request. */
const FORKED = 'fork.branch'

/** The saved fork branch, else `branch`; step 8 reads it and never chooses one. */
export function forkedAs(root: string, plan: number, branch: string): string {
  return maybe(root, plan, FORKED)?.trim() ?? branch
}

/** The branch a part of outside plan `parent` is cut from and lands on: while its pull request is open from a saved `fork.branch`, the side branch `<fork.branch>-fix`, which no pull request runs from; else `asm/<id>`. */
export function sideOf(db: Db, root: string, parent: number): string
export function sideOf(db: Db, root: string, parent: number | undefined): string | undefined
export function sideOf(db: Db, root: string, parent: number | undefined): string | undefined {
  if (parent === undefined) return undefined
  const branch = `asm/${String(parent)}`, head = forkedAs(root, parent, branch)
  return opened(db, parent) === null || head === branch ? branch : `${head}-fix`
}

/** Before a fix part is cut, a side branch our fork lacks is pushed as a new ref at the pull request head, as `founded` seeds `asm/<id>`; returns `sideOf`. */
export function seedSide(db: Db, root: string, parent: number, wire: Wire): string {
  const side = sideOf(db, root, parent), dir = srcDir(root, parent)
  if (side === `asm/${String(parent)}` || onFork(dir, side)) return side
  const head = forkedAs(root, parent, side)
  git(dir, ['fetch', '--no-tags', 'origin', `+refs/heads/${head}:refs/remotes/origin/${head}`])
  wire.send(dir, `${git(dir, ['rev-parse', `refs/remotes/origin/${head}`]).trim()}:refs/heads/${side}`)
  return side
}

/** A branch our fork held before any pull request only moves forward, so the squash goes out under the first free `<branch>-<n>`. */
export function forkBranch(db: Db, root: string, plan: number, dir: string, branch: string): string {
  const saved = maybe(root, plan, FORKED)?.trim()
  if (saved !== undefined) return saved
  if (opened(db, plan) !== null || !onFork(dir, branch)) return branch
  let n = 2
  while (onFork(dir, `${branch}-${String(n)}`)) n += 1
  const name = `${branch}-${String(n)}`
  put(root, plan, FORKED, name)
  return name
}

export function onFork(dir: string, branch: string): boolean {
  return git(dir, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]).trim() !== ''
}
