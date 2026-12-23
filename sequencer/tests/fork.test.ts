import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { checkout, cloned, fetchMain, maybe, put, type Checkout } from '../workspace.ts'
import { git } from './bases.ts'
import { world } from './world.ts'

const BRANCH = 'widget-12-a1'

afterEach(() => { vi.unstubAllEnvs() })

/** Adds `lib/dep`, a submodule of `remotes/acme/dep` at the second of its two commits whose `.gitmodules` url is `url`, to the upstream's main. */
function submoduled(root: string, url = join(root, 'remotes/acme/dep')): void {
  vi.stubEnv('GIT_CONFIG_COUNT', '1')
  vi.stubEnv('GIT_CONFIG_KEY_0', 'protocol.file.allow')
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'always')
  const dep = join(root, 'remotes/acme/dep')
  mkdirSync(dep, { recursive: true })
  git(dep, ['init', '-q'])
  for (const body of ['one\n', 'two\n']) committed(dep, 'Dep.txt', body)
  const upstream = join(root, 'remotes/acme/widget')
  git(upstream, ['submodule', 'add', '-q', dep, 'lib/dep'])
  committed(upstream, '.gitmodules', `[submodule "lib/dep"]\n\tpath = lib/dep\n\turl = ${url}\n`)
}

function committed(dir: string, path: string, body: string): void {
  writeFileSync(join(dir, path), body)
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', path])
}

const head = (dir: string): string => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
const again = (root: string): Checkout => checkout(root, 1, 'acme/widget', BRANCH, 'main', () => '')

test('D1 a missing fork is forked once, then cloned from main', () => {
  const w = world()
  const upstream = join(w.root, 'remotes/acme/widget')
  const fork = join(w.root, 'remotes/caliperforge/widget')
  rmSync(fork, { recursive: true, force: true })
  const calls: string[][] = []
  const exec = (args: string[]): string => {
    calls.push(args)
    cpSync(upstream, fork, { recursive: true })
    return ''
  }

  const out = checkout(w.root, 1, 'acme/widget', BRANCH, 'main', exec)
  expect(calls).toEqual([['repo', 'fork', 'acme/widget', '--org', 'caliperforge', '--clone=false']])
  expect(cloned(out.dir)).toBe(true)
  expect(out.branch).toBe(BRANCH)
  expect(out.base).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: upstream, encoding: 'utf8' }).trim())
})

test('D2 an existing fork makes no gh call', () => {
  const w = world()
  const exec = (): string => { throw new Error('forked') }

  expect(cloned(checkout(w.root, 1, 'acme/widget', BRANCH, 'main', exec).dir)).toBe(true)
})

test('a missing fork of ours is forked from its source once', () => {
  const w = world()
  const fork = join(w.root, 'remotes/caliperforge/widget')
  rmSync(fork, { recursive: true, force: true })
  const calls: string[][] = []
  const exec = (args: string[]): string => {
    calls.push(args)
    cpSync(join(w.root, 'remotes/acme/widget'), fork, { recursive: true })
    return ''
  }

  const out = checkout(w.root, 1, 'caliperforge/widget', BRANCH, 'main', exec, [], 'acme/widget')
  expect(calls).toEqual([['repo', 'fork', 'acme/widget', '--org', 'caliperforge', '--clone=false']])
  expect(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: out.dir, encoding: 'utf8' }).trim()).toBe(fork)
})

test('an existing fork with a source makes no gh call', () => {
  const w = world()
  const exec = (): string => { throw new Error('forked') }

  expect(cloned(checkout(w.root, 1, 'caliperforge/widget', BRANCH, 'main', exec, [], 'acme/widget').dir)).toBe(true)
})

test('D2 a master-only target is cut from its master', () => {
  const w = world()
  const upstream = join(w.root, 'remotes/acme/widget')
  for (const repo of [upstream, join(w.root, 'remotes/caliperforge/widget')]) execFileSync('git', ['branch', '-m', 'main', 'master'], { cwd: repo })
  const exec = (): string => { throw new Error('forked') }

  const out = checkout(w.root, 1, 'acme/widget', BRANCH, 'main', exec)
  expect(out.base).toBe(execFileSync('git', ['rev-parse', 'master'], { cwd: upstream, encoding: 'utf8' }).trim())
  expect(maybe(w.root, 1, 'base.sha')).toBe(`${out.base}\n`)
})

test('D3 an unreachable fork throws offline and forks nothing', () => {
  const w = world()
  writeFileSync(join(w.root, '.cf/git-base'), 'http://127.0.0.1:9')
  const calls: string[][] = []
  const exec = (args: string[]): string => { calls.push(args); return '' }

  expect(() => checkout(w.root, 1, 'acme/widget', BRANCH, 'main', exec)).toThrow(/Failed to connect to/)
  expect(calls).toEqual([])
})

test('D3 empty remotes throw and write no base', () => {
  const w = world()
  for (const slug of ['acme/widget', 'caliperforge/widget']) {
    const dir = join(w.root, 'remotes', slug)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    git(dir, ['init', '-q'])
  }

  expect(() => checkout(w.root, 1, 'acme/widget', BRANCH, 'main', () => '')).toThrow(/couldn't find remote ref HEAD/)
  expect(maybe(w.root, 1, 'base.sha')).toBeNull()
})

test('a Base: branch only upstream holds is cut at its sha', () => {
  const w = world()
  const upstream = join(w.root, 'remotes/acme/widget')
  git(upstream, ['checkout', '-q', '-b', 'feat/x'])
  committed(upstream, 'feat.ts', 'export const feat = 1\n')
  const sha = head(upstream)
  git(upstream, ['checkout', '-q', 'main'])
  put(w.root, 1, 'ask.md', `# hello\n\n**Base:** feat/x at ${sha}\n`)

  const out = checkout(w.root, 1, 'acme/widget', BRANCH, 'feat/x', () => '')
  expect(out.base).toBe(sha)
  expect(maybe(w.root, 1, 'base.sha')).toBe(`${sha}\n`)
  expect(existsSync(join(out.dir, 'feat.ts'))).toBe(true)
  expect(fetchMain(out.dir)).toBe(sha)
})

test('a Base: branch upstream lacks throws and writes no base', () => {
  const w = world()

  expect(() => checkout(w.root, 1, 'acme/widget', BRANCH, 'feat/gone', () => '')).toThrow(/couldn't find remote ref refs\/heads\/feat\/gone/)
  expect(maybe(w.root, 1, 'base.sha')).toBeNull()
})

test('a fresh checkout fills the submodule main carries', () => {
  const w = world()
  put(w.root, 1, 'issue.md', '- lib/dep\n')
  submoduled(w.root)

  expect(readFileSync(join(again(w.root).dir, 'lib/dep/Dep.txt'), 'utf8')).toBe('two\n')
})

test('a reused checkout fills a submodule left empty', () => {
  const w = world()
  put(w.root, 1, 'issue.md', '- lib/dep\n')
  submoduled(w.root)
  git(again(w.root).dir, ['submodule', 'deinit', '-q', '-f', 'lib/dep'])

  expect(readFileSync(join(again(w.root).dir, 'lib/dep/Dep.txt'), 'utf8')).toBe('two\n')
})

test('a submodule moved in the checkout keeps its commit', () => {
  const w = world()
  put(w.root, 1, 'issue.md', '- lib/dep\n')
  submoduled(w.root)
  const sub = join(again(w.root).dir, 'lib/dep')
  git(sub, ['checkout', '-q', 'HEAD~1'])
  const pinned = head(sub)

  again(w.root)
  expect(head(sub)).toBe(pinned)
})

test('a submodule url that does not resolve throws every time', () => {
  const w = world()
  put(w.root, 1, 'issue.md', '- lib/dep\n')
  submoduled(w.root, join(w.root, 'remotes/acme/gone'))

  expect(() => again(w.root)).toThrow(/submodule lib\/dep does not fetch: [^]*remotes\/acme\/gone/)
  expect(() => again(w.root)).toThrow(/submodule lib\/dep does not fetch: [^]*remotes\/acme\/gone/)
})
