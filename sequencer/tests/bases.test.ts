import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { eventsOf } from '../../store/events.ts'
import { dropPlan, planById, rewind } from '../../store/plans.ts'
import { tick } from '../index.ts'
import { freshBase } from '../merge.ts'
import { headOf } from '../push.ts'
import { CARRY, checkout, cloned, get, git, maybe, put, SELF, srcDir } from '../workspace.ts'
import { OURS, WORLDS } from './bases.ts'
import { approve, built, CARRIED, internalPlan, moveMain, ours, plan, stub, watched, world, type World } from './world.ts'

const ID = 2
const BRANCH = 'p2-let-an-internal-plan-run'
const EDIT = 'export const edited = true'

/** A `branch` one commit past `from` in `remote`, adding `file`: its tip. */
function branched(remote: string, branch: string, file: string, from = 'main'): string {
  git(remote, ['checkout', '-q', '-B', branch, from])
  writeFileSync(join(remote, file), 'export const branched = 1\n')
  git(remote, ['add', '-A'])
  git(remote, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', branch])
  const tip = git(remote, ['rev-parse', 'HEAD']).trim()
  git(remote, ['checkout', '-q', 'main'])
  return tip
}

/** Our repo with a `redesign` branch one commit past `main`, and an internal plan whose ask names no base. */
function redesign(): { w: World; tip: string } {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, ID)
  return { w, tip: branched(join(w.root, 'remotes', SELF), 'redesign', 'redesign.ts') }
}

function gitless(run: () => void): void {
  const path = process.env.PATH
  process.env.PATH = mkdtempSync(join(tmpdir(), 'cf-path-'))
  try { run() } finally { process.env.PATH = path }
}

test('D1 world and ours trees copy from base with no git on PATH', () => {
  gitless(() => {
    for (const [files, ci] of WORLDS) {
      const { root } = world('warm', undefined, files, ci)
      for (const repo of ['acme/widget', 'caliperforge/widget']) expect(existsSync(join(root, 'remotes', repo, '.git/HEAD'))).toBe(true)
    }
    for (const [files, ci] of OURS) {
      const { root } = world()
      ours(root, files, ci)
      expect(existsSync(join(root, 'remotes', SELF, '.git/HEAD'))).toBe(true)
    }
  })
})

test('D2 a tree with no base throws and names it', () => {
  gitless(() => {
    const { root } = world()
    expect(() => world('warm', undefined, { 'nope.ts': '' })).toThrow('nope.ts')
    expect(() => { ours(root, { 'nope.ts': '' }) }).toThrow('nope.ts')
  })
})

test('D1 a main clone checked out from redesign is cut again', () => {
  const { w, tip } = redesign()
  checkout(w.root, ID, SELF, BRANCH)
  built(w.root, ID, EDIT)
  expect(checkout(w.root, ID, SELF, BRANCH, 'redesign').recut).toBe('main')
  expect(git(srcDir(w.root, ID), ['config', 'cf.base']).trim()).toBe('redesign')
  expect(get(w.root, ID, 'base.sha').trim()).toBe(tip)
  expect(get(w.root, ID, CARRY)).toContain(`+${EDIT}`)
})

test('D2 a clone checked out from its own base is reused', () => {
  const { w } = redesign()
  checkout(w.root, ID, SELF, BRANCH)
  built(w.root, ID, EDIT)
  expect(checkout(w.root, ID, SELF, BRANCH).recut).toBeNull()
  expect(maybe(w.root, ID, CARRY)).toBeNull()
  expect(readFileSync(join(srcDir(w.root, ID), 'src/hello.ts'), 'utf8')).toContain(EDIT)
})

test('D3 a tick that cuts the clone again logs base_recut', async () => {
  const { w } = redesign()
  const wire = watched([], w.root, ID)
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  built(w.root, ID, EDIT)
  expect(eventsOf(w.db, ID, 'base_recut')).toEqual([])
  put(w.root, ID, 'ask.md', `${get(w.root, ID, 'ask.md')}\nBase: redesign\n`)
  rewind(w.db, ID, 2)
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(eventsOf(w.db, ID, 'base_recut')).toEqual([
    { actor: 'workspace', outcome: 'pass', message: 'cut again from redesign: the clone was cut from main' }])
})

/** A plan built on main whose ask `edit` then rewrites, ticked once more from its checkout. */
async function reasked(edit: (ask: string) => string): Promise<{ w: World; tip: string }> {
  const { w, tip } = redesign()
  const wire = watched([], w.root, ID)
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  built(w.root, ID, EDIT)
  put(w.root, ID, 'ask.md', edit(get(w.root, ID, 'ask.md')))
  rewind(w.db, ID, 2)
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  return { w, tip }
}

test('D1 a bold Base line after the title cuts the clone again', async () => {
  const { w, tip } = await reasked((ask) => ask.replace('\n', '\n**Base:** redesign\n'))
  expect(eventsOf(w.db, ID, 'base_recut')).toEqual([
    { actor: 'workspace', outcome: 'pass', message: 'cut again from redesign: the clone was cut from main' }])
  expect(get(w.root, ID, 'base.sha').trim()).toBe(tip)
})

test('D3 a Base named mid-line leaves the cut on main', async () => {
  const { w } = await reasked((ask) => `${ask}\nBuilt on the new look (Base: redesign).\n`)
  expect(eventsOf(w.db, ID, 'base_recut')).toEqual([])
})

test('an outside ask gaining Base: feat/x at sha is cut again', async () => {
  const w = world()
  approve(w.db, w.target)
  const tip = branched(join(w.root, 'remotes/acme/widget'), 'feat/x', 'feat.ts')
  const wire = watched([], w.root, 1)
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(() => git(srcDir(w.root, 1), ['config', 'cf.base'])).toThrow()
  built(w.root, 1, EDIT)
  put(w.root, 1, 'ask.md', `${get(w.root, 1, 'ask.md')}\n**Base:** feat/x at ${tip}\n`)
  rewind(w.db, 1, 2)
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(eventsOf(w.db, 1, 'base_recut')).toEqual([
    { actor: 'workspace', outcome: 'pass', message: 'cut again from feat/x: the clone was cut from main' }])
  expect(git(srcDir(w.root, 1), ['config', 'cf.base']).trim()).toBe('feat/x')
  expect(get(w.root, 1, 'base.sha').trim()).toBe(tip)
  expect(existsSync(join(srcDir(w.root, 1), 'feat.ts'))).toBe(true)
})

test('D3 a recut at review sends the plan back to the build', async () => {
  const { w } = redesign()
  const wire = watched([], w.root, ID)
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  built(w.root, ID, EDIT)
  put(w.root, ID, 'ask.md', `${get(w.root, ID, 'ask.md')}\nBase: redesign\n`)
  rewind(w.db, ID, 4)
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(planById(w.db, ID)).toMatchObject({ step: 2, state: 'running' })
  expect(get(w.root, ID, CARRY)).toContain(`+${EDIT}`)
  expect(eventsOf(w.db, ID, 'review').map((e) => e.message)).toEqual([
    'cut again from redesign; back to the build to re-apply its diff'])
})

/** A clone built on `redesign`, and the `redesign` tip one commit past the one it was cut at. */
function onRedesign(): { w: World; tip: string; next: string } {
  const { w, tip } = redesign()
  checkout(w.root, ID, SELF, BRANCH, 'redesign')
  built(w.root, ID, EDIT)
  return { w, tip, next: branched(join(w.root, 'remotes', SELF), 'redesign', 'later.ts', 'redesign') }
}

test('a clone on a Base branch takes its new tip at freshBase', () => {
  const { w, next } = onRedesign()
  expect(freshBase(w.db, w.root, plan(w.db, ID))).toBeNull()
  expect(get(w.root, ID, 'base.sha').trim()).toBe(next)
  expect(existsSync(join(srcDir(w.root, ID), 'later.ts'))).toBe(true)
})

test('a main clone keeps its base when main moved elsewhere', () => {
  const { w } = redesign()
  checkout(w.root, ID, SELF, BRANCH)
  built(w.root, ID, EDIT)
  const { sha } = headOf(w.root, ID)
  const base = get(w.root, ID, 'base.sha')
  moveMain(w.root, 'other.ts')
  expect(freshBase(w.db, w.root, plan(w.db, ID))).toBeNull()
  expect(git(srcDir(w.root, ID), ['rev-parse', 'HEAD']).trim()).toBe(sha)
  expect(get(w.root, ID, 'base.sha')).toBe(base)
})

test('a reused clone missing the pinned sha is cut again there', () => {
  const { w, tip, next } = onRedesign()
  put(w.root, ID, 'ask.md', `${get(w.root, ID, 'ask.md')}\nBase: redesign at ${next}\n`)
  expect(checkout(w.root, ID, SELF, BRANCH, 'redesign').recut).toBe(`redesign at ${tip.slice(0, 12)}`)
  expect(get(w.root, ID, 'base.sha').trim()).toBe(next)
  expect(get(w.root, ID, CARRY)).toContain(`+${EDIT}`)
})

test('a pin HEAD already holds leaves the clone as it is', () => {
  const { w, tip } = onRedesign()
  put(w.root, ID, 'ask.md', `${get(w.root, ID, 'ask.md')}\nBase: redesign at ${tip}\n`)
  expect(checkout(w.root, ID, SELF, BRANCH, 'redesign').recut).toBeNull()
  expect(maybe(w.root, ID, CARRY)).toBeNull()
  expect(readFileSync(join(srcDir(w.root, ID), 'src/hello.ts'), 'utf8')).toContain(EDIT)
})

test('a pin no remote holds throws and keeps the clone', () => {
  const { w, tip } = onRedesign()
  put(w.root, ID, 'ask.md', `${get(w.root, ID, 'ask.md')}\nBase: redesign at ${'d'.repeat(40)}\n`)
  expect(() => checkout(w.root, ID, SELF, BRANCH, 'redesign')).toThrow()
  expect(get(w.root, ID, 'base.sha').trim()).toBe(tip)
  expect(cloned(srcDir(w.root, ID))).toBe(true)
  expect(maybe(w.root, ID, CARRY)).toBeNull()
})
