import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { heads } from '../guard.ts'

const PR = 'https://github.com/acme/widget/pull/375'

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
