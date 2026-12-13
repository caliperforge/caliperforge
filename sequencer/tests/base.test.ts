import { expect, test } from 'vitest'
import type { Gh } from '../../rails/ci-green/index.ts'
import { ofKind } from '../../store/events.ts'
import { GREEN, onBase } from '../base.ts'
import { drop, put } from '../workspace.ts'
import { RUN, world } from './world.ts'

const HEAD = { fork: 'caliperforge/widget', branch: 'ci', sha: 'b'.repeat(40) }
const BASE = RUN.replace(/1$/, '2')
const SMOKE = { workflow: 'smoke', status: 'completed', conclusion: 'failure', gates: true }

/** The head's red smoke run listed on `ci`, the base's listed only by commit as `base` says; `run rerun` goes in `log` and sets it going. */
function byCommit(log: string[], base: { status: string; conclusion: string } | null): Gh {
  return (args) => {
    if (args[1] === 'rerun') {
      log.push(args.join(' '))
      if (base !== null) base.status = 'in_progress'
      return ''
    }
    if (args.includes('--log-failed')) return 'job\tstep\n'
    if (args.includes('--commit')) return JSON.stringify(base === null ? [] : [{ headSha: 'a'.repeat(40), ...base, url: BASE, workflowName: 'smoke' }])
    return JSON.stringify(args.includes('ci') ? [{ headSha: HEAD.sha, status: 'completed', conclusion: 'failure', url: RUN, workflowName: 'smoke' }] : [])
  }
}

test('a gh that throws is logged once and refuses as before', () => {
  const { db, root, plan } = world()
  put(root, plan, GREEN, `ci ${'a'.repeat(40)}\n`)
  const broken: Gh = () => { throw new Error('gh: 502\nretry later') }
  expect(onBase(db, root, plan, HEAD, [`${RUN} ci.red`], [], broken)).toBeNull()
  expect(ofKind(db, 'swallowed').map((e) => [e.plan, e.actor, e.message])).toEqual([[plan, 'onBase', 'gh: 502']])
})

test('no green head nor base.sha, or a span not red, reads no gh', () => {
  const { db, root, plan } = world()
  const calls: string[][] = []
  const gh: Gh = (args) => { calls.push(args); throw new Error('gh: read') }
  drop(root, plan, 'base.sha')
  expect(onBase(db, root, plan, HEAD, [`${RUN} ci.red`], [], gh)).toBeNull()
  put(root, plan, GREEN, `ci ${'a'.repeat(40)}\n`)
  expect(onBase(db, root, plan, HEAD, [`${RUN} ci.red`, `${RUN} ci.pending`], [], gh)).toBeNull()
  expect(calls).toEqual([])
  expect(ofKind(db, 'swallowed')).toEqual([])
})

test('a base run listed only by commit is re-run and excuses', () => {
  const { db, root, plan } = world()
  put(root, plan, GREEN, `ci ${'a'.repeat(40)}\n`)
  const log: string[] = []
  const base = { status: 'completed', conclusion: 'success' }
  const judged = (): unknown => onBase(db, root, plan, HEAD, [`${RUN} ci.red`], [SMOKE], byCommit(log, base))
  expect(judged()).toBe('waits on smoke re-running at aaaaaaaaaaaa')
  expect(judged()).toBe('waits on smoke re-running at aaaaaaaaaaaa')
  Object.assign(base, { status: 'completed', conclusion: 'failure' })
  expect(judged()).toEqual([{ ...SMOKE, base: ['job: step'] }])
  expect(log).toEqual(['run rerun 2 --repo caliperforge/widget'])
})

test('no base run by commit, or a base re-run green, refuses', () => {
  const { db, root, plan } = world()
  put(root, plan, GREEN, `ci ${'a'.repeat(40)}\n`)
  const log: string[] = []
  expect(onBase(db, root, plan, HEAD, [`${RUN} ci.red`], [SMOKE], byCommit(log, null))).toBeNull()
  expect(log).toEqual([])
  const base = { status: 'completed', conclusion: 'success' }
  const judged = (): unknown => onBase(db, root, plan, HEAD, [`${RUN} ci.red`], [SMOKE], byCommit(log, base))
  expect(judged()).toBe('waits on smoke re-running at aaaaaaaaaaaa')
  expect(judged()).toBe('waits on smoke re-running at aaaaaaaaaaaa')
  base.status = 'completed'
  expect(judged()).toBeNull()
})
