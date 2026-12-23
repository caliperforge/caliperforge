import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { run, type Run } from '../cli/gh.ts'
import type { Narrowing } from '../runner/packet.ts'
import { BUILT, excluded } from './checks.ts'
import { cut, filled } from './parent.ts'

/** The plan's scratch checkout. No `plans/` segment: `runner/packet.ts:admits()` bars one from a reviewer cwd. */
export function planDir(root: string, plan: number): string {
  return join(root, '.cf/work', String(plan))
}

export function srcDir(root: string, plan: number): string {
  const dir = join(planDir(root, plan), 'src')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function put(root: string, plan: number, name: string, body: string): string {
  const dir = planDir(root, plan)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, body)
  return path
}

export function get(root: string, plan: number, name: string): string {
  return readFileSync(join(planDir(root, plan), name), 'utf8')
}

export function maybe(root: string, plan: number, name: string): string | null {
  const path = join(planDir(root, plan), name)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

/** `ask.briefed.md` is the ask the standing brief was written from. */
export function ruled(root: string, plan: number): string | null {
  const copy = maybe(root, plan, 'ask.briefed.md')
  const ask = maybe(root, plan, 'ask.md')
  if (copy === null || ask === null || ask === copy) return null
  return ask.startsWith(copy) ? ask.slice(copy.length) : ask
}

export function rulings(root: string, plan: number): string {
  const text = maybe(root, plan, 'rulings.md')?.trim() ?? ''
  return text === '' ? '' : `\n\n# Rulings\n\n${text}`
}

export function drop(root: string, plan: number, name: string): void {
  rmSync(join(planDir(root, plan), name), { force: true })
}

/** A finished plan's checkout and scratch folder go; its paper stays: the ask, the refusals, the handbacks, the transcripts and the verdict trees are the only record of what the seats said. */
export function reap(root: string, plans: number[]): number[] {
  return plans.filter((plan) => {
    if (unarchived(root, plan, join(planDir(root, plan), 'src'))) return false
    const gone = ['src', 'scratch'].map((name) => join(planDir(root, plan), name)).filter((dir) => existsSync(dir))
    for (const dir of gone) rmSync(dir, { recursive: true, force: true })
    return gone.length > 0
  })
}

/** A plan stopped at a wall whose suite never reached `fuzz-bench/suites/`, so `src/` holds its only copy. */
function unarchived(root: string, plan: number, src: string): boolean {
  const made = maybe(root, plan, 'generate.json')
  if (made === null) return false
  const { suite, wall, partial } = JSON.parse(made) as { suite: string; wall?: string; partial?: string }
  return wall !== undefined && partial === undefined && existsSync(join(src, suite))
}

export function move(root: string, plan: number, from: string, to: string): string {
  const body = get(root, plan, from)
  put(root, plan, to, body)
  rmSync(join(planDir(root, plan), from))
  return body
}

/** The builder's hand-back, once a `removed-tests.md` it wrote in the checkout has joined the plan folder's, so no diff, rail or push carries it. */
export function handedBack(root: string, plan: number): string {
  const moved = maybe(root, plan, 'src/removed-tests.md')
  const kept = maybe(root, plan, 'removed-tests.md')
  if (moved !== null) put(root, plan, 'removed-tests.md', kept === null ? moved : `${kept}\n${moved}`)
  drop(root, plan, 'src/removed-tests.md')
  return get(root, plan, 'step-2.handback.md')
}

/** Only step 1 starts from the ask: the builder at step 2 still reads `refusal.md` for a signal's words. */
export function afresh(root: string, plan: number, step: number): void {
  if (step !== 1) return
  for (const name of ['refusal.md', 'question.md']) {
    if (maybe(root, plan, name) !== null) move(root, plan, name, name.replace('.md', '.prev.md'))
  }
}

export function doneIds(issue: string): string[] {
  const ids = [...issue.matchAll(/^\s*[-*]\s*\**(D\d+)\**/gm)].map((m) => m[1] ?? '')
  return ids.length === 0 ? ['D1'] : [...new Set(ids)]
}

/** The org account every target is forked into. A branch is pushed here; it is never cut from here. */
export const FORK = 'caliperforge'

/** The GitHub account that comments, claims and gets assigned on our behalf. */
export const OPERATOR = 'michael-moffett'

/** Our own repository: the tree an internal plan is branched in, and the one its PR is opened on. */
export const SELF = `${FORK}/caliperforge`

/** the private repo the sign-off cards live on, apart from our public tickets and pull requests. */
export const SIGNOFF = `${FORK}/signoff`

/** A path at the checkout's root that names the language its builder must be able to compile. */
const LANGUAGES: [string, string][] = [['kotlin', 'kotlin'], ['Cargo.toml', 'rust'], ['go.mod', 'go'],
  ['pyproject.toml', 'python'], ['Gemfile', 'ruby'], ['composer.json', 'php']]

export interface Checkout {
  dir: string
  branch: string
  base: string
  recut: string | null
}

export function repoName(repo: string): string {
  return repo.split('/')[1] ?? repo
}

export function branchOf(repo: string, issue: number, attempt: number, part = ''): string {
  return `${repoName(repo)}-${String(issue)}${part === '' ? '' : `-${part}`}-a${String(attempt)}`
}

/** The branch an internal plan works on: the plan number, then the issue title as a slug. */
export function internalBranch(plan: number, title: string): string {
  return `p${String(plan)}-${slugged(title)}`
}

function slugged(title: string): string {
  const cut = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '')
  return cut === '' ? 'issue' : cut
}

/** The ticket's title: the first heading of the brief, or of the ask the plan was filed with when the brief has none. */
export function titleOf(root: string, plan: number): string | null {
  const heading = (name: string): string | null => /^#\s+(.*)$/m.exec(maybe(root, plan, name) ?? '')?.[1]?.trim() ?? null
  return heading('issue.md') ?? heading('ask.md')
}

export function gitBase(root: string): string {
  const path = join(root, '.cf/git-base')
  return existsSync(path) ? readFileSync(path, 'utf8').trim() : 'https://github.com'
}

export function remote(base: string, slug: string): string {
  return base.includes('://') ? `${base}/${slug}.git` : join(base, slug)
}

/**
 * The ref a tree is cut from and landed on. A plan on our own repo has `origin` and `upstream` the same
 * repository -- ours -- so for it this ref is `origin/main` exactly; for a target it is the stranger's
 * default branch, or the upstream branch its `Base:` line names, which our fork may sit behind; for a part of an outside plan it is our fork's `asm/<parent>`.
 */
export const MAIN = 'refs/remotes/upstream/main'

/** main is re-read before a tree is cut and before a base is judged, so nothing starts from a stale ref. */
export function fetchMain(dir: string): string {
  git(dir, ['fetch', '--no-tags', 'origin', '+HEAD:refs/remotes/origin/main'])
  const from = assembled(dir)
  git(dir, ['fetch', '--no-tags', from?.startsWith('asm/') === true ? 'origin' : 'upstream', `+${from === null ? 'HEAD' : `refs/heads/${from}`}:${MAIN}`])
  return git(dir, ['rev-parse', MAIN]).trim()
}

/** The fork branch `checkout` wrote as the clone's `cf.base`; git throws on an unset key. */
export function assembled(dir: string): string | null {
  return tried(dir, ['config', 'cf.base'])?.trim() ?? null
}

/** The newest main the branch holds: `main` itself unless main has moved on without it. */
export function mergeBase(dir: string): string {
  return git(dir, ['merge-base', 'HEAD', MAIN]).trim()
}

export function reground(root: string, plan: number): void {
  put(root, plan, 'base.sha', `${mergeBase(srcDir(root, plan))}\n`)
}

/** A recorded base that `base` has passed moves up to it; one `base` does not hold stands. */
export function overtaken(root: string, plan: number, base: string): void {
  const was = maybe(root, plan, 'base.sha')?.trim()
  if (was === undefined || was === base) return
  if (tried(srcDir(root, plan), ['merge-base', '--is-ancestor', was, base]) !== null) put(root, plan, 'base.sha', `${base}\n`)
}

export const COMMITTER = ['-c', 'user.email=cf@caliperforge.dev', '-c', 'user.name=caliperforge']

export function mergeMain(dir: string): void {
  git(dir, [...COMMITTER, 'merge', '--no-edit', MAIN])
}

/** In a merge of `MAIN` into HEAD, "theirs" is main. */
export function theirs(dir: string, path: string): void {
  git(dir, ['checkout', '--theirs', '--', path])
}

export function commitMerge(dir: string, paths: string[]): void {
  git(dir, ['add', '--', ...paths])
  git(dir, [...COMMITTER, 'commit', '--no-edit'])
}

export function committed(root: string, plan: number): void {
  const dir = join(planDir(root, plan), 'src')
  if (!cloned(dir)) return
  git(dir, ['add', '-A'])
  if (tried(dir, ['diff', '--cached', '--quiet']) === null) git(dir, [...COMMITTER, 'commit', '-q', '-m', 'the builder\'s diff, for the measurer'])
}

/** A checkout whose HEAD holds commits on top of `base.sha`, so a restart that drops it would drop them. */
export function ahead(root: string, plan: number): boolean {
  const dir = join(planDir(root, plan), 'src')
  const base = maybe(root, plan, 'base.sha')?.trim()
  return base !== undefined && cloned(dir) && headSha(dir) !== base && tried(dir, ['merge-base', '--is-ancestor', base, 'HEAD']) !== null
}

/**
 * A merge that could not be made leaves no trace. `merge --abort` restores the tree; when git refused
 * before it touched a file there is no merge to abort and the throw is the proof the tree is already clean.
 */
export function abortMerge(dir: string): void {
  tried(dir, ['merge', '--abort'])
}

export function unmerged(dir: string): string[] {
  return git(dir, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter((path) => path !== '')
}

/** Unmerged paths: a tree a tick stopped mid-merge in. Nothing is committed, signed or landed from one. */
export function conflicted(dir: string): boolean {
  return unmerged(dir).length > 0
}

/**
 * the live kernel tree is the machine's, not a seat's. Every seat and reviewer works in
 * `.cf/work/<plan>/src`, so a cwd under the root that is not one is the tree the tick itself runs from.
 */
export function liveTree(root: string, cwd: string): boolean {
  const rel = relative(resolve(root), resolve(cwd))
  if (rel.startsWith('..')) return false
  return !/^\.cf[/\\]work[/\\]\d+[/\\]src([/\\]|$)/.test(rel)
}

/**
 * `--no-local`: a hardlinked clone shares an object store with its source, and the builder must not reach back through it.
 * `core.hooksPath` is set here and not at step 8, so every push out of a plan checkout meets the pre-push hook, not just the kernel's.
 * The build-output exclude is written here too: a builder runs xcodebuild at step 2, before the rails do.
 */
export function checkout(root: string, plan: number, repo: string, branch: string, from = 'main', exec: Run = run, listed: string[] = [], source = repo): Checkout {
  const recut = rebased(root, plan, from)
  const dir = srcDir(root, plan)
  const done = maybe(root, plan, 'base.sha')
  if (done === null && readdirSync(dir).length > 0) renameSync(dir, `${dir}.stale-${String(Date.now())}`)
  if (done !== null && cloned(dir)) { fetchMain(dir); standOn(dir, branch, done.trim()); excluded(dir, [], listed); unstage(dir); return filled({ dir, branch, base: done.trim(), recut }) }
  const base = gitBase(root)
  const fork = remote(base, `${FORK}/${repoName(repo)}`)
  if (!found(planDir(root, plan), fork)) exec(['repo', 'fork', source, '--org', FORK, '--clone=false'])
  git(planDir(root, plan), ['clone', '--no-local', '--origin', 'origin',
    '-c', `remote.upstream.url=${remote(base, repo)}`,
    '-c', 'remote.upstream.fetch=+refs/heads/*:refs/remotes/upstream/*',
    fork, dir])
  git(dir, ['config', 'core.hooksPath', join(root, 'hooks')])
  if (from !== 'main') git(dir, ['config', 'cf.base', from])
  excluded(dir, [], listed)
  const head = fetchMain(dir)
  const restored = prBranch(root, plan, dir) ?? maybe(root, plan, PR_BRANCH)?.trim() ?? (done !== null && pushed(dir, branch) ? branch : null)
  if (restored !== null) {
    const start = done === null && maybe(root, plan, CARRY) !== null ? head : `origin/${restored}`
    git(dir, ['checkout', '-B', restored, start])
    const forked = git(dir, ['merge-base', 'HEAD', MAIN]).trim()
    put(root, plan, 'base.sha', `${forked}\n`)
    return filled({ dir, branch: restored, base: forked, recut })
  }
  const at = pinned(root, plan, dir) ?? head
  cut(root, plan, dir, branch, at)
  return filled({ dir, branch, base: at, recut })
}

/** A clone cut from another branch than the one the plan is now cut from, or whose HEAD lacks the sha the ask pins, is cut again, its diff carried: the base the old clone was cut from, or null. */
function rebased(root: string, plan: number, from: string): string | null {
  const src = join(planDir(root, plan), 'src')
  const base = maybe(root, plan, 'base.sha')
  if (base === null || !cloned(src)) return null
  const was = assembled(src) ?? 'main'
  if (was === from) {
    const pin = pinned(root, plan, src)
    if (pin === null || tried(src, ['merge-base', '--is-ancestor', pin, 'HEAD']) !== null) return null
    recut(root, plan)
    return `${was} at ${base.trim().slice(0, 12)}`
  }
  recut(root, plan)
  return was
}

/** `Repository not found` is GitHub's 404; `does not appear to be a git repository` is a missing path under a local `.cf/git-base`. */
function found(cwd: string, url: string): boolean {
  try {
    git(cwd, ['ls-remote', url, 'HEAD'])
    return true
  } catch (error) {
    if (error instanceof Error && /Repository not found|does not appear to be a git repository/.test(error.message)) return false
    throw error
  }
}

/** The exclude file skips only untracked paths, so a file in a `BUILT` folder an earlier diff staged leaves the index here. */
function unstage(dir: string): void {
  const built = paths(git(dir, ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard', '--', ...BUILT.map((out) => `:(glob)**/${out}**`)]))
  if (built.length === 0) return
  const kept = new Set(paths(git(dir, ['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...built])))
  const dropped = built.filter((path) => !kept.has(path))
  if (dropped.length > 0) git(dir, ['rm', '--cached', '-q', '--', ...dropped])
}

/** A `base.sha` moved to a commit HEAD does not contain re-checks the branch out there; it may sit on a branch the clone never fetched. */
function standOn(dir: string, branch: string, base: string): void {
  if (tried(dir, ['merge-base', '--is-ancestor', base, 'HEAD']) !== null) return
  if (!holds(dir, base)) git(dir, ['fetch', '--no-tags', '--all'])
  git(dir, ['checkout', '-B', branch, base])
}

/** The commit the ask's `Base:` line names by sha; git throws on one no remote holds. */
export function pinned(root: string, plan: number, dir: string): string | null {
  const sha = /^(?:Base:|\*\*Base:\*\*) (?:[\w./-]+ at )?([0-9a-f]{7,40})\b/m.exec(maybe(root, plan, 'ask.md') ?? '')?.[1]
  if (sha === undefined) return null
  if (!holds(dir, sha)) git(dir, ['fetch', '--no-tags', '--all'])
  return git(dir, ['rev-parse', '--verify', `${sha}^{commit}`]).trim()
}

export function restand(root: string, plan: number): void {
  const base = maybe(root, plan, 'base.sha')
  const dir = srcDir(root, plan)
  if (base !== null && cloned(dir)) standOn(dir, git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), base.trim())
}

function paths(listed: string): string[] {
  return listed.split('\0').filter((path) => path !== '')
}

/** a plan reopened after its checkout was reaped starts from the branch it already pushed, never a fresh cut of main. */
function pushed(dir: string, branch: string): boolean {
  return tried(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`]) !== null
}

/** `<folded> <signed>`: the one commit the first push sent, and the approved head it was folded from. */
export const PR_HEAD = 'pr.head'

/** The head branch of a pull request `cf adopt` took on, which the plan's checkout starts from. */
export const PR_BRANCH = 'pr.branch'

/**
 * The fork branch holding the commit the first push sent, apart from `main`, the rehearsal `-next` and the fix parts' side branch `<branch>-fix` seeded at it.
 * A throw removes `dir`: a clone left on `main` would be reused on the next tick as the plan's branch.
 */
function prBranch(root: string, plan: number, dir: string): string | null {
  const head = maybe(root, plan, PR_HEAD)
  if (head === null) return null
  const sha = head.trim().split(' ')[0] ?? ''
  try {
    const found = git(dir, ['for-each-ref', '--contains', sha, '--format=%(refname:lstrip=3)', 'refs/remotes/origin/'])
      .split('\n').filter((name) => name !== '' && name !== 'HEAD' && name !== 'main' && !name.endsWith('-next'))
    const names = found.filter((name) => !(name.endsWith('-fix') && found.includes(name.slice(0, -4))))
    const [name, ...rest] = names
    if (name !== undefined && rest.length === 0) return name
    throw new Error(`pr.head ${sha.slice(0, 12)} is on ${String(names.length)} fork branches: ${names.join(', ')}`)
  } catch (err) {
    rmSync(dir, { recursive: true, force: true })
    throw err
  }
}

export function cloned(dir: string): boolean {
  return existsSync(join(dir, '.git'))
}

/** What the checkout is written in, by the directory a builder would have to work in. */
export function languageOf(dir: string): string | null {
  if (swift(dir)) return 'swift'
  for (const [sub, language] of LANGUAGES) if (existsSync(join(dir, sub))) return language
  return null
}

/** an Xcode project or a Swift package at the checkout's root is a Swift tree. */
function swift(dir: string): boolean {
  if (existsSync(join(dir, 'Package.swift'))) return true
  return existsSync(dir) && readdirSync(dir).some((name) => name.endsWith('.xcodeproj'))
}

/** Everything the builder changed, against the sha the branch was cut from. */
export function gitDiff(dir: string, base: string): string {
  git(dir, ['add', '-A', '--intent-to-add'])
  return git(dir, ['diff', '--ignore-submodules=dirty', base])
}

/** The tree as a reviewer saw it, named by a sha nothing commits: what a later round diffs against. */
export function snapshot(dir: string): string {
  git(dir, ['add', '-A'])
  return git(dir, ['write-tree']).trim()
}

/** a re-cut checkout no longer holds the tree a reviewer judged before it; asking git for it throws. */
export function holds(dir: string, sha: string): boolean {
  return tried(dir, ['cat-file', '-e', sha]) !== null
}

export function diffSince(dir: string, tree: string): string {
  git(dir, ['add', '-A', '--intent-to-add'])
  return git(dir, ['diff', tree])
}

/**
 * The plan's diff read against the tree a reviewer judged. A path that moved but the plan's diff
 * does not touch came in with main, not from the builder; a path the plan's diff names that did not
 * move stands at the blob it had at that verdict.
 */
export function narrowing(dir: string, tree: string, base: string): Narrowing {
  git(dir, ['add', '-A', '--intent-to-add'])
  const moved = new Set(names(dir, tree))
  const plan = names(dir, base)
  return {
    changed: plan.filter((path) => moved.has(path)),
    merged: [...moved].filter((path) => !plan.includes(path)),
    unchanged: plan.filter((path) => !moved.has(path)).map((path): [string, string] => [path, blob(dir, tree, path)]),
  }
}

function names(dir: string, since: string): string[] {
  return git(dir, ['diff', '--name-only', since]).split('\n').filter((path) => path !== '')
}

function blob(dir: string, tree: string, path: string): string {
  return git(dir, ['ls-tree', tree, '--', path]).split(/\s+/)[2] ?? 'absent'
}

/**
 * The two file sets a merge is judged by, read before it is made: what main has changed since
 * this branch was cut, and what the branch has changed over the same span. The builder's work is
 * committed by `headOf` before this is called, so `mine` is the whole of it.
 */
export function merging(dir: string, base: string, main: string): { incoming: string[]; mine: string[] } {
  return { incoming: changedNames(dir, base, main), mine: changedNames(dir, base, 'HEAD') }
}

function changedNames(dir: string, from: string, to: string): string[] {
  return git(dir, ['diff', '--name-only', from, to]).split('\n').filter((path) => path !== '')
}

export function headSha(dir: string): string {
  return git(dir, ['rev-parse', 'HEAD']).trim()
}

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
}

export function tried(cwd: string, args: string[]): string | null {
  const ran = spawnSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (ran.error !== undefined) throw ran.error
  return ran.status === 0 ? ran.stdout : null
}

/** The builder's work, saved across a re-cut. Between the two checkouts it is the only copy of it. */
export const CARRY = 'step-2.diff.prev'

/**
 * A conflicting merge moves the base: git still meets two changes to the same lines if main's version is
 * only handed alongside. So the builder's diff is saved, the checkout is dropped, and the next tick cuts a
 * new one from main for that diff to be re-applied onto.
 */
export function recut(root: string, plan: number): string {
  const diff = diffOf(root, plan)
  put(root, plan, CARRY, diff)
  drop(root, plan, 'base.sha')
  drop(root, plan, 'base.merged')
  rmSync(srcDir(root, plan), { recursive: true, force: true })
  return diff
}

/**
 * The saved diff, while the new checkout holds nothing of its own: the work still to be re-applied.
 * The file is not deleted once it has been -- a checkout that holds the work answers for itself here,
 * and the carried copy stays as the record of what crossed the re-cut, like the rest of a plan's paper.
 */
export function carried(root: string, plan: number): string | null {
  return live(root, plan).trim() === '' ? maybe(root, plan, CARRY) : null
}

/** Without a real checkout the workspace starts empty, so every file in it is an addition. */
export function diffOf(root: string, plan: number): string {
  const diff = live(root, plan)
  return diff.trim() === '' ? maybe(root, plan, CARRY) ?? diff : diff
}

function live(root: string, plan: number): string {
  const src = srcDir(root, plan)
  const base = maybe(root, plan, 'base.sha')
  if (base !== null && cloned(src)) return gitDiff(src, base.trim())
  return additions(src)
}

function additions(src: string): string {
  return files(src).map((path) => {
    const body = readFileSync(path, 'utf8')
    const lines = body.split('\n')
    const rel = relative(src, path)
    return `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${String(lines.length)} @@\n${lines.map((l) => `+${l}`).join('\n')}`
  }).join('\n')
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)])
}
