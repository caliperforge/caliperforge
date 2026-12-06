import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { decide, headDigest } from '../../store/approvals.ts'
import { guard, heads } from '../guard.ts'
import { watched, world } from './world.ts'

const PR = 'https://github.com/acme/widget/pull/375'

function committed(): { dir: string; sha: string } {
  const dir = mkdtempSync(join(tmpdir(), 'cf-guard-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one'], { cwd: dir })
  return { dir, sha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim() }
}

test('guard holds a push onto an open PR head until the ceo signs', () => {
  const w = world()
  const { dir, sha } = committed()
  const wire = { ...watched([], w.root, 1), heads: (): string[] => [PR] }
  expect(guard(w.db, w.root, 1, dir, 'HEAD:refs/heads/topic', wire)).toEqual({ outcome: 'needs_coo', spans: ['pr_head_guard'],
    note: `topic is the head of ${PR}; no ceo approval row for ${sha.slice(0, 12)}` })
  decide(w.db, 'plan', 1, headDigest(sha), null)
  expect(guard(w.db, w.root, 1, dir, 'HEAD:refs/heads/topic', wire)).toBeNull()
})

test('guard passes a push onto a branch that heads no open PR', () => {
  const w = world()
  const wire = { ...watched([], w.root, 1), heads: (): string[] => [] }
  expect(guard(w.db, w.root, 1, committed().dir, 'HEAD:refs/heads/topic', wire)).toBeNull()
})

function cloneOf(origin: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-guard-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: dir })
  return dir
}

function logging(parent: string | null): { calls: string[][]; read: (args: string[]) => unknown } {
  const calls: string[][] = []
  const read = (args: string[]): unknown => {
    calls.push(args)
    if (args[1] !== 'repos/caliperforge/widget') return [{ html_url: PR }]
    return parent === null ? { full_name: 'caliperforge/widget' } : { full_name: 'caliperforge/widget', parent: { full_name: parent } }
  }
  return { calls, read }
}

test('heads lists the parent open pulls over plain GET calls', () => {
  const { calls, read } = logging('acme/widget')
  expect(heads(cloneOf('https://github.com/caliperforge/widget.git'), 'topic', read)).toEqual([PR])
  expect(calls).toEqual([['api', 'repos/caliperforge/widget'], ['api', 'repos/acme/widget/pulls?state=open&head=caliperforge:topic&per_page=100']])
})

test('heads of a local-path origin makes no gh call', () => {
  const { calls, read } = logging('acme/widget')
  expect(heads(cloneOf(join(tmpdir(), 'widget')), 'topic', read)).toEqual([])
  expect(calls).toEqual([])
})

test('heads of a repo that is no fork is empty', () => {
  const { calls, read } = logging(null)
  expect(heads(cloneOf('https://github.com/caliperforge/widget'), 'topic', read)).toEqual([])
  expect(calls).toEqual([['api', 'repos/caliperforge/widget']])
})
