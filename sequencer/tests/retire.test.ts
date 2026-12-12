import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Gh } from '../../rails/ci-green/index.ts'
import { based, cancel, moved } from '../retire.ts'
import { git, put, srcDir } from '../workspace.ts'
import { watched } from './world.ts'

const FORK = 'caliperforge/widget'
const OLD = 'widget-12-a1-next'
const NEW = 'widget-12-a2-next'

/** `statuses` are the runs listed on `branch`, ids from 1; a `run cancel` goes in `log` once the first `throws` have thrown `message`; `run view` reads `viewed`. */
function runs(log: string[], branch: string, statuses: string[], throws = 0, viewed = 'completed', message = 'HTTP 502'): Gh {
  let thrown = 0
  return (args) => {
    if (args[1] === 'view') return JSON.stringify({ status: viewed })
    if (args[1] === 'cancel') {
      if (thrown < throws) {
        thrown += 1
        throw new Error(message)
      }
      log.push(args.join(' '))
      return ''
    }
    const on = args[args.indexOf('--branch') + 1] === branch ? statuses : []
    return JSON.stringify(on.map((status, i) => ({ status, url: `https://github.com/${FORK}/actions/runs/${String(i + 1)}` })))
  }
}

function root(): string {
  return mkdtempSync(join(tmpdir(), 'retire-'))
}

test('a new -next cancels only the old one’s unfinished runs', () => {
  const log: string[] = []
  const at = root()
  const wire = watched(log, at, 1, runs(log, OLD, ['queued', 'completed']))
  moved(at, 1, FORK, OLD, wire)
  moved(at, 1, FORK, NEW, wire)
  expect(log).toEqual([`unrehearse ${FORK} ${OLD}`, `run cancel 1 --repo ${FORK}`])
})

test('a first send or the same -next again retires nothing', () => {
  const log: string[] = []
  const at = root()
  const wire = watched(log, at, 1, runs(log, OLD, ['queued']))
  moved(at, 1, FORK, OLD, wire)
  moved(at, 1, FORK, OLD, wire)
  expect(log).toEqual([])
})

function forwarded(log: string[], at: string, branch: string, statuses: string[]): ReturnType<typeof watched> {
  return { ...watched(log, at, 1, runs(log, branch, statuses)),
    merged: () => ({ default_branch: branch }),
    forward: (fork: string, base: string) => void log.push(`forward ${fork} ${base}`) }
}

test('D4 a move cancels the fork’s running main runs', () => {
  const log: string[] = []
  const at = root()
  put(at, 1, 'base.sha', 'a1\n')
  based(at, 1, FORK, forwarded(log, at, 'main', ['in_progress']))
  expect(log).toEqual([`forward ${FORK} a1`, `run cancel 1 --repo ${FORK}`])
})

test('D1 a master-default fork cancels its runs on master', () => {
  const log: string[] = []
  const branches: string[] = []
  const at = root()
  put(at, 1, 'base.sha', 'a1\n')
  const wire = forwarded(log, at, 'master', ['queued', 'completed'])
  based(at, 1, FORK, { ...wire, runs: (args) => {
    if (args[1] === 'list') branches.push(args[args.indexOf('--branch') + 1] ?? '')
    return wire.runs(args)
  } })
  expect(branches).toEqual(['master'])
  expect(log).toEqual([`forward ${FORK} a1`, `run cancel 1 --repo ${FORK}`])
})

test('D3 a wire with no forward makes no call', () => {
  const log: string[] = []
  const at = root()
  const calls: string[][] = []
  const record = (args: string[]): string => { calls.push(args); return '[]' }
  based(at, 1, FORK, { ...watched(log, at, 1, record), merged: record })
  expect(calls).toEqual([])
  expect(log).toEqual([])
})

test('D4 a fork read with no default_branch throws', () => {
  const log: string[] = []
  const at = root()
  put(at, 1, 'base.sha', 'a1\n')
  const wire = { ...forwarded(log, at, 'main', ['in_progress']), merged: () => ({}) }
  expect(() => { based(at, 1, FORK, wire) }).toThrow()
  expect(log).toEqual([`forward ${FORK} a1`])
})

test('D4 a rewritten base.sha reaches the next move', () => {
  const log: string[] = []
  const at = root()
  const wire = forwarded(log, at, 'main', [])
  put(at, 1, 'base.sha', 'a1\n')
  based(at, 1, FORK, wire)
  put(at, 1, 'base.sha', 'b2\n')
  based(at, 1, FORK, wire)
  expect(log).toEqual([`forward ${FORK} a1`, `forward ${FORK} b2`])
})

const PQC = 'feat/pqc-signers'

/** A checkout on `cf.base` PQC; its bare `origin` holds PQC only if `held`. */
function cut(at: string, held: boolean): void {
  const origin = join(at, 'origin.git')
  const dir = srcDir(at, 1)
  git(at, ['init', '--bare', '-q', origin])
  git(dir, ['init', '-q'])
  git(dir, ['config', 'cf.base', PQC])
  git(dir, ['remote', 'add', 'origin', origin])
  if (!held) return
  git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base'])
  git(dir, ['push', '-q', 'origin', `HEAD:refs/heads/${PQC}`])
}

test('a cf.base branch the fork lacks is created at base.sha', () => {
  const log: string[] = []
  const at = root()
  cut(at, false)
  put(at, 1, 'base.sha', 'a1\n')
  based(at, 1, FORK, { ...forwarded(log, at, PQC, ['in_progress']), merged: () => { throw new Error('the default branch is read') } })
  expect(log).toEqual([`send src a1:refs/heads/${PQC}`, `run cancel 1 --repo ${FORK}`])
})

test('a cf.base branch the fork holds is forwarded and cancelled', () => {
  const log: string[] = []
  const at = root()
  cut(at, true)
  put(at, 1, 'base.sha', 'a1\n')
  based(at, 1, FORK, { ...forwarded(log, at, PQC, ['in_progress']),
    merged: () => { throw new Error('the default branch is read') },
    forward: (fork: string, base: string, from: string | null) => void log.push(`forward ${fork} ${base} ${String(from)}`) })
  expect(log).toEqual([`forward ${FORK} a1 ${PQC}`, `run cancel 1 --repo ${FORK}`])
})

test('a cancel that throws leaves the rest cancelled', () => {
  const log: string[] = []
  cancel(FORK, OLD, runs(log, OLD, ['queued', 'in_progress'], 1))
  expect(log).toEqual([`run cancel 2 --repo ${FORK}`])
})

test('a cancel that throws on a run still in progress rethrows', () => {
  const log: string[] = []
  expect(() => { cancel(FORK, OLD, runs(log, OLD, ['queued', 'in_progress'], 1, 'in_progress')) }).toThrow('HTTP 502')
  expect(log).toEqual([])
})

test('a cancel refused as completed passes over a stale status', () => {
  const log: string[] = []
  cancel(FORK, OLD, runs(log, OLD, ['queued', 'in_progress'], 1, 'queued', 'Cannot cancel a workflow run that is completed'))
  expect(log).toEqual([`run cancel 2 --repo ${FORK}`])
})
