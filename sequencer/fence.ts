import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ROSTER, SEED } from '../cli/digests.ts'
import { retired } from '../rails/test-weakened/index.ts'
import { eventsOf } from '../store/events.ts'
import { filesOf } from '../store/files.ts'
import type { Db } from '../store/index.ts'
import { planById } from '../store/plans.ts'
import { section, TEST } from './brief.ts'
import { homeOf } from './home.ts'
import { outsideRows, owns } from './outside.ts'

/** The manifest entry that says a seat's fence is the file list the brief settled, not a directory. */
export const BRIEF_FILES = 'brief:files'

/** The manifest entry `owner/name:path` that admits `path` on that repo only. */
const SCOPED = /^([^/:]+\/[^/:]+):(.+)$/

/** The paths a seat may write: its manifest's, or the brief's files, a listed test admitting its test folder and a listed `pyproject.toml` the `uv.lock` beside it and a root `.gitmodules` `lib` and a passed `## Pinned` install `package.json` and `package-lock.json` and the paths issue.md owns under `## Outside the files`, where the manifest says so or the plan is an outside one. */
export function fenceFor(db: Db, plan: number, manifest: string[], issue = ''): string[] {
  const home = manifest.some((p) => SCOPED.test(p)) ? homeOf(planById(db, plan)) : null
  const writePaths = manifest.flatMap((p) => {
    const hit = SCOPED.exec(p)
    if (hit === null) return [p]
    return hit[1] === home ? [String(hit[2])] : []
  })
  if (!writePaths.includes(BRIEF_FILES) && (writePaths.length === 0 || planById(db, plan).target_id === null)) return writePaths
  const paths = filesOf(db, plan).map((f) => f.path)
  const locks = paths.filter((p) => /(?:^|\/)pyproject\.toml$/.test(p)).map((p) => join(dirname(p), 'uv.lock'))
  return [...new Set([...paths, ...paths.flatMap((p) => /^(?:[^/]*\/)*?(?:[Tt]ests?|spec|__tests__)(?=\/)/.exec(p)?.[0] ?? []), ...locks, ...(paths.includes('.gitmodules') ? ['lib'] : []), ...(eventsOf(db, plan, 'pinned').some((e) => e.outcome === 'pass') ? ['package.json', 'package-lock.json'] : []), ...outsideRows(issue).map((r) => r.replace(/\/$/, ''))])]
}

/**
 * The paths a kernel build touched that its brief's file list does not hold. A test beside a listed
 * file is the builder's to write, and so is a path its handback or brief owns under `## Outside the files` with the
 * reason the ask cannot be met without it: the reviewers judge the reason. So are the package files a brief with
 * `## Pinned` rows has the machine write. A plan with no list is not fenced.
 */
export function strays(touched: string[], listed: string[], handback: string, brief = ''): string[] {
  if (listed.length === 0) return []
  const owned = [handback, brief].flatMap(outsideRows)
  if (section(brief, '## Pinned').trim() !== '') owned.push('package.json', 'package-lock.json')
  return touched.filter((path) => !owns(owned, path) && !admits(listed, path))
}

/** A listed path, a test beside one, or a digest file step 3 fills itself. */
function admits(listed: string[], path: string): boolean {
  if (listed.includes(path) || path === ROSTER || path === SEED || path.startsWith('rules/roster/')) return true
  if (!TEST.test(path)) return false
  const dir = dirname(path)
  return listed.some((l) => {
    const tests = join(dirname(l), 'tests')
    return dir === dirname(l) || dir === tests || dir.startsWith(`${tests}/`)
  })
}

/** A relative specifier after `from`, `import` or `import(`. */
const IMPORT = /\b(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g

/**
 * The failing test files, when none is listed and each directly imports a path the diff changed; `null` otherwise.
 */
export function broken(src: string, tests: string[], listed: string[], changed: string[]): string[] | null {
  const files = [...new Set(tests.map((t) => (t.split(' ')[0] ?? '').replace(/:\d+$/, '')))]
  if (listed.length === 0 || files.length === 0 || files.some((f) => listed.includes(f))) return null
  const reaches = (file: string): boolean => existsSync(join(src, file))
    && [...readFileSync(join(src, file), 'utf8').matchAll(IMPORT)].some((m) => changed.includes(join(dirname(file), m[1] ?? '')))
  return files.every(reaches) ? files : null
}

/** A row a builder names a file for deletion with: `- <path>`, with or without a reason after it. */
const GONE = /^\s*[-*]\s*`?([A-Za-z0-9_+./-]+(?:\.[A-Za-z0-9]+|\/[A-Za-z0-9_+-]+))`?\s*(?:(?:—|–|--?)\s+\S.*)?$/

/**
 * The paths a build says to remove. A builder holds Read, Write, Edit, Glob and Grep and no
 * shell, so a build that should drop a file can only empty it; it names the paths here instead and
 * the kernel does the removing. Named twice is named once. Once a `-` or `*` row before the next heading or the closing fence names a path, every
 * other row is a note; until then each is unread but a `- removed:` line the test-weakened rail reads. A ``` code-fence line wrapping the list or the done block is not a row.
 */
export function deletions(handback: string): { paths: string[]; unread: string[] } {
  const rows = rowsUnder(handback, '## Deleted').filter((l) => /^[-*]/.test(l))
  const paths = [...new Set(rows.flatMap((l) => GONE.exec(l)?.[1] ?? []))]
  return { paths, unread: paths.length > 0 ? [] : rows.filter((l) => retired(l) === '') }
}

export const rowsUnder = (handback: string, heading: string): string[] =>
  (section(handback, heading).split(/^(?:---|#{1,6}\s.*)$/m)[0] ?? '').split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('```'))

/** A migration a diff creates: `--- /dev/null` over `+++ b/schema/NNNN_*.sql`. */
const MADE = /^--- \/dev\/null\n\+\+\+ b\/(schema\/(\d{4})_[^\n/]*\.sql)$/gm

/**
 * A migration the build created, numbered at or below one the checkout already holds. `migrate` applies only
 * what is above the store's `user_version`, so the live store would never run it.
 */
export function renumbered(src: string, diff: string): string[] {
  const made = [...diff.matchAll(MADE)].map((m) => ({ path: String(m[1]), n: Number(m[2]) }))
  const dir = join(src, 'schema')
  if (made.length === 0 || !existsSync(dir)) return []
  const mine = new Set(made.map((m) => m.path))
  const held = readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f) && !mine.has(`schema/${f}`)).map((f) => Number(f.slice(0, 4)))
  const top = Math.max(0, ...held)
  return made.filter((m) => m.n <= top).map((m) => m.path)
}
