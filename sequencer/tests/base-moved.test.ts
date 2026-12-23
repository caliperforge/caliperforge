import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Gh } from '../../rails/ci-green/index.ts'
import { eventsOf, logged } from '../../store/events.ts'
import { drift } from '../drift.ts'
import { outgrown } from '../outgrown.ts'
import { assembled, checkout, fetchMain, git, headSha, maybe, put, unmerged, type Checkout } from '../workspace.ts'
import { db, NOW, REGISTRY } from './drifting.ts'
import { plan, world, type World } from './world.ts'

const BRANCH = 'widget-12-a1'
const T = ['-c', 'user.email=t@t', '-c', 'user.name=t']

function committed(dir: string, path: string, body: string): void {
  writeFileSync(join(dir, path), body)
  git(dir, ['add', '-A'])
  git(dir, [...T, 'commit', '-qm', path])
}

/** A clone cut from upstream's `feat/x`, whose tip is `sha`, with both `ask.md` and `issue.md` naming it. */
function cut(): { w: World; upstream: string; sha: string; out: Checkout } {
  const w = world()
  const upstream = join(w.root, 'remotes/acme/widget')
  git(upstream, ['checkout', '-q', '-b', 'feat/x'])
  committed(upstream, 'feat.ts', 'export const feat = 1\n')
  const sha = headSha(upstream)
  git(upstream, ['checkout', '-q', 'main'])
  for (const name of ['ask.md', 'issue.md']) put(w.root, 1, name, `# hello\n\n**Base:** feat/x at ${sha}\n`)
  return { w, upstream, sha, out: checkout(w.root, 1, 'acme/widget', BRANCH, 'feat/x', () => '') }
}

function merged(upstream: string): void {
  git(upstream, [...T, 'merge', '-q', '--no-ff', '--no-edit', 'feat/x'])
  git(upstream, ['branch', '-q', '-D', 'feat/x'])
}

const answers = (listed: string): Gh => () => listed

test('a merged and deleted Base: branch moves onto main', () => {
  const { w, upstream, sha, out } = cut()
  writeFileSync(join(out.dir, 'edit.ts'), 'export const edit = 1\n')
  merged(upstream)
  const tip = headSha(upstream)

  expect(outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', answers('[{"number":375}]'))).toBe('main')
  expect(git(out.dir, ['rev-parse', 'HEAD~1']).trim()).toBe(tip)
  expect(git(out.dir, ['show', 'HEAD:edit.ts'])).toBe('export const edit = 1\n')
  expect(maybe(w.root, 1, 'base.sha')).toBe(`${tip}\n`)
  for (const name of ['ask.md', 'issue.md']) expect(maybe(w.root, 1, name)).toBe(`# hello\n\n**Base:** main at ${tip}\n`)
  expect(eventsOf(w.db, 1, 'base_moved')).toEqual([{ actor: 'workspace', outcome: 'pass',
    message: `feat/x at ${sha} merged and was deleted; moved onto main at ${tip}` }])
})

test('a failed fetch puts the clone back for the next lap', () => {
  const { w, upstream, sha, out } = cut()
  merged(upstream)
  const tip = headSha(upstream)
  const origin = git(out.dir, ['remote', 'get-url', 'origin']).trim()
  const head = headSha(out.dir)
  git(out.dir, ['remote', 'set-url', 'origin', join(w.root, 'missing')])

  expect(() => outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', answers('[{"number":375}]'))).toThrow()
  expect(headSha(out.dir)).toBe(head)
  expect(assembled(out.dir)).toBe('feat/x')
  expect(maybe(w.root, 1, 'base.sha')).toBe(`${sha}\n`)

  git(out.dir, ['remote', 'set-url', 'origin', origin])
  expect(outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', answers('[{"number":375}]'))).toBe('main')
  expect(git(out.dir, ['rev-parse', 'HEAD']).trim()).toBe(tip)
  expect(maybe(w.root, 1, 'base.sha')).toBe(`${tip}\n`)
  expect(maybe(w.root, 1, 'ask.md')).toBe(`# hello\n\n**Base:** main at ${tip}\n`)
  expect(eventsOf(w.db, 1, 'base_moved')).toHaveLength(1)
})

test('a moved plan is checked out again from main', () => {
  const { w, upstream, out } = cut()
  merged(upstream)
  const tip = headSha(upstream)
  outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', answers('[{"number":375}]'))

  expect(checkout(w.root, 1, 'acme/widget', BRANCH, 'main', () => '')).toMatchObject({ base: tip, recut: null })
  expect(assembled(out.dir)).toBeNull()
  expect(fetchMain(out.dir)).toBe(tip)
})

test('a move that conflicts with main is held for the COO', () => {
  const { w, upstream, sha, out } = cut()
  committed(out.dir, 'feat.ts', 'export const feat = 3\n')
  merged(upstream)
  committed(upstream, 'feat.ts', 'export const feat = 2\n')
  const head = headSha(out.dir)
  const ask = maybe(w.root, 1, 'ask.md')

  expect(outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', answers('[{"number":375}]'))).toMatchObject({ outcome: 'needs_coo', spans: ['feat.ts'] })
  expect(headSha(out.dir)).toBe(head)
  expect(maybe(w.root, 1, 'base.sha')).toBe(`${sha}\n`)
  expect(assembled(out.dir)).toBe('feat/x')
  expect(maybe(w.root, 1, 'ask.md')).toBe(ask)
  expect(unmerged(out.dir)).toEqual([])
  expect(existsSync(join(out.dir, '.git/CHERRY_PICK_HEAD'))).toBe(false)
})

test('a gone Base: branch with no merged pull request stays', () => {
  const { w, upstream } = cut()
  git(upstream, ['branch', '-q', '-D', 'feat/x'])
  const ask = maybe(w.root, 1, 'ask.md')

  expect(outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', answers('[]'))).toBe('feat/x')
  expect(maybe(w.root, 1, 'ask.md')).toBe(ask)
  expect(() => checkout(w.root, 1, 'acme/widget', BRANCH, 'feat/x', () => '')).toThrow(/couldn't find remote ref/)
})

test('a Base: branch upstream still holds asks gh nothing', () => {
  const { w } = cut()
  const gh: Gh = () => { throw new Error('gh') }

  expect(outgrown(w.db, w.root, plan(w.db, 1), 'acme/widget', gh)).toBe('feat/x')
})

test('a swallowed missing remote ref is base_branch_merged drift', () => {
  const entry = REGISTRY.filter((e) => e.name === 'base_branch_merged')
  const d = db()
  const swallowed = (message: string): void => {
    logged(d, { plan: 1, kind: 'swallowed', actor: 'workspace', outcome: 'pass', message, pointer: null, run: null }, '2026-10-02 10:00:00')
  }
  swallowed('fatal: unable to access the remote')
  expect(drift(d, entry, NOW)).toEqual([])
  swallowed("fatal: couldn't find remote ref refs/heads/feat/x")
  expect(drift(d, entry, NOW)).toMatchObject([{ name: 'base_branch_merged', state: 'seen', newest: '2026-10-02 10:00:00' }])
})
