import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { eventsOf } from '../../store/events.ts'
import { roundMessage } from '../folded.ts'
import { messageOf } from '../push.ts'
import { WAIVED } from '../waived.ts'
import { put, srcDir } from '../workspace.ts'
import { world, type World } from './world.ts'

const row = (id: string): string => `  - id: ${id}\n    status: done\n    pointer: docs/guide.md:3\n`

function forked(handback: string): { w: World; head: string; first: string } {
  const w = world()
  const dir = srcDir(w.root, 1)
  const git = (args: string[]): string => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  execFileSync('git', ['init', '-q', '--bare', join(w.root, 'fork.git')])
  git(['init', '-q', '-b', 'widget-12'])
  git(['remote', 'add', 'origin', join(w.root, 'fork.git')])
  git(['commit', '--allow-empty', '-qm', 'round 1'])
  const first = git(['rev-parse', 'HEAD'])
  put(w.root, 1, `findings-${first}.md`, '- G1 docs/guide.md:3 the guide calls signMessage. More.\n')
  git(['commit', '--allow-empty', '-qm', 'round 2'])
  git(['push', '-q', 'origin', 'widget-12'])
  const head = git(['rev-parse', 'HEAD'])
  put(w.root, 1, `findings-${head}.md`, '- G2 docs/guide.md:9 the Mu tests repeat a helper. More.\n')
  put(w.root, 1, 'issue.md', '# docs(ts): guide signs\n\n**What:** the guide signs\n')
  put(w.root, 1, 'step-2.handback.md', handback)
  return { w, head, first }
}

test('a round names its summary and the G rows at the fork head', () => {
  const { w } = forked(`built\n\n---\nsummary: Guide signs with signTransaction. The Mu tests share one helper\ndone:\n${row('G1')}${row('G2')}---\n`)
  expect(roundMessage(w.db, w.root, 1)).toBe('docs(ts): Guide signs with signTransaction\n\nThe Mu tests share one helper\n\nGreptile: G2')
})

test('a round with no summary line commits messageOf, logged once', () => {
  const { w } = forked(`built\n\n---\ndone:\n${row('G2')}---\n`)
  roundMessage(w.db, w.root, 1)
  expect(roundMessage(w.db, w.root, 1)).toBe(messageOf(w.root, 1))
  expect(eventsOf(w.db, 1, 'push.message_fallback')).toEqual([{ actor: 'push', outcome: 'pass', message: 'no summary: line in step-2.handback.md' }])
})

test('a G row listed only at an older sha commits messageOf', () => {
  const { w, head } = forked(`built\n\n---\nsummary: Guide signs\ndone:\n${row('G1')}---\n`)
  expect(roundMessage(w.db, w.root, 1)).toBe(messageOf(w.root, 1))
  expect(eventsOf(w.db, 1, 'push.message_fallback')).toEqual([{ actor: 'push', outcome: 'pass', message: `no done G or R row listed at ${head.slice(0, 12)}` }])
})

test('a G row listed at a waived same-tree commit is named', () => {
  const { w, first } = forked(`built\n\n---\nsummary: Guide signs\ndone:\n${row('G1')}---\n`)
  put(w.root, 1, WAIVED, `${first} coo fork silent\n`)
  expect(roundMessage(w.db, w.root, 1)).toBe('docs(ts): Guide signs\n\nGreptile: G1')
  expect(eventsOf(w.db, 1, 'push.message_fallback')).toEqual([])
})

test('a waiver naming an unknown sha falls back', () => {
  const { w, head } = forked(`built\n\n---\nsummary: Guide signs\ndone:\n${row('G1')}---\n`)
  put(w.root, 1, WAIVED, `${'f'.repeat(40)} coo fork silent\n`)
  put(w.root, 1, `findings-${'f'.repeat(40)}.md`, '- G1 docs/guide.md:3 the guide calls signMessage. More.\n')
  roundMessage(w.db, w.root, 1)
  expect(roundMessage(w.db, w.root, 1)).toBe(messageOf(w.root, 1))
  expect(eventsOf(w.db, 1, 'push.message_fallback')).toEqual([{ actor: 'push', outcome: 'pass', message: `no done G or R row listed at ${head.slice(0, 12)}` }])
})

test('an R-only round names its summary and no Greptile ids', () => {
  const { w } = forked(`built\n\n---\nsummary: Guide signs with signTransaction. The Mu tests share one helper\ndone:\n${row('R7')}---\n`)
  expect(roundMessage(w.db, w.root, 1)).toBe('docs(ts): Guide signs with signTransaction\n\nThe Mu tests share one helper')
  expect(eventsOf(w.db, 1, 'push.message_fallback')).toEqual([])
})
