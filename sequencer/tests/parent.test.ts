import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { fill } from '../parent.ts'
import { git } from './bases.ts'

afterEach(() => { vi.unstubAllEnvs() })

function committed(dir: string, path: string, body: string): void {
  writeFileSync(join(dir, path), body)
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', path])
}

/**
 * A plain clone at `<plan>/src` of an upstream holding `lib/a`, which holds `inner`, and `lib/b`; `<plan>` holds `notes`.
 * With `ours`, `lib/a`'s url is `https://github.com/caliperforge/a`, which git reads as `<root>/<ours>/a`.
 */
function planned(notes: Record<string, string>, ours?: string): string {
  vi.stubEnv('GIT_CONFIG_COUNT', '2')
  vi.stubEnv('GIT_CONFIG_KEY_0', 'protocol.file.allow')
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'always')
  const root = mkdtempSync(join(tmpdir(), 'cf-fill-'))
  vi.stubEnv('GIT_CONFIG_KEY_1', `url.${join(root, ours ?? '')}/.insteadOf`)
  vi.stubEnv('GIT_CONFIG_VALUE_1', 'https://github.com/caliperforge/')
  for (const name of ['inner', 'a', 'b', 'upstream']) {
    mkdirSync(join(root, name))
    git(join(root, name), ['init', '-q'])
    committed(join(root, name), 'README', `${name}\n`)
  }
  git(join(root, 'a'), ['submodule', 'add', '-q', join(root, 'inner'), 'inner'])
  committed(join(root, 'a'), 'README', 'a holds inner\n')
  for (const name of ['a', 'b']) git(join(root, 'upstream'), ['submodule', 'add', '-q', join(root, name), `lib/${name}`])
  if (ours !== undefined) git(join(root, 'upstream'), ['config', '-f', '.gitmodules', 'submodule.lib/a.url', 'https://github.com/caliperforge/a'])
  committed(join(root, 'upstream'), 'README', 'upstream holds lib\n')
  mkdirSync(join(root, 'plan'))
  git(join(root, 'plan'), ['clone', '-q', join(root, 'upstream'), 'src'])
  for (const [name, body] of Object.entries(notes)) writeFileSync(join(root, 'plan', name), body)
  return join(root, 'plan', 'src')
}

const status = (dir: string): string[] => execFileSync('git', ['submodule', 'status', '--recursive'], { cwd: dir, encoding: 'utf8' })
  .trim().split('\n').map((line) => `${line.startsWith('-') ? 'empty' : 'fetched'} ${line.slice(1).split(' ')[1] ?? ''}`)

test('a plan that names no submodule fetches none', () => {
  const src = planned({})
  fill(src)
  expect(status(src)).toEqual(['empty lib/a', 'empty lib/b'])
})

test('a submodule our org hosts is fetched unnamed, first level', () => {
  const src = planned({}, '')
  fill(src)
  expect(status(src)).toEqual(['fetched lib/a', 'empty lib/a/inner', 'empty lib/b'])
})

test('an unresolvable submodule our org hosts throws its path', () => {
  const src = planned({}, 'missing')
  expect(() => { fill(src) }).toThrow(/submodule lib\/a does not fetch/)
})

test('our own repo fetches every empty submodule, first level', () => {
  const src = planned({})
  git(src, ['config', 'remote.upstream.url', 'https://github.com/caliperforge/keychain-diff.git'])
  fill(src)
  expect(status(src)).toEqual(['fetched lib/a', 'empty lib/a/inner', 'fetched lib/b'])
})

test("a stranger's upstream fetches no unnamed submodule", () => {
  const src = planned({})
  git(src, ['config', 'remote.upstream.url', 'https://github.com/acme/kit.git'])
  fill(src)
  expect(status(src)).toEqual(['empty lib/a', 'empty lib/b'])
})

test('an unresolvable submodule on our own repo throws its path', () => {
  const src = planned({})
  git(src, ['config', 'remote.upstream.url', 'https://github.com/caliperforge/keychain-diff.git'])
  git(src, ['config', '-f', '.gitmodules', 'submodule.lib/b.url', join(src, 'missing')])
  expect(() => { fill(src) }).toThrow(/submodule lib\/b does not fetch/)
})

test('a path issue.md names is fetched alone, first level', () => {
  const src = planned({ 'issue.md': 'Read `lib/a`.\n' })
  fill(src)
  expect(status(src)).toEqual(['fetched lib/a', 'empty lib/a/inner', 'empty lib/b'])
})

test('a path only rulings.md names is fetched', () => {
  const src = planned({ 'rulings.md': '- lib/b/ holds it\n' })
  fill(src)
  expect(status(src)).toEqual(['empty lib/a', 'fetched lib/b'])
})

test('a longer or deeper path does not name lib/a', () => {
  const src = planned({ 'issue.md': 'lib/ab and x/lib/a\n' })
  fill(src)
  expect(status(src)).toEqual(['empty lib/a', 'empty lib/b'])
})
