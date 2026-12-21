import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { amendIssue } from '../amend.ts'
import { heard } from '../heard.ts'
import { actions, createRepo, describePr, dispatch, fileIssue, forward, gh, installed, openPr, rehearse, run, type Read, type Run } from '../gh.ts'

const FORK = 'caliperforge/widget'
const BRANCH = 'widget-12-a1-next'
const BASE = '9f47b85f'
const PATCH = ['api', '-X', 'PATCH', `repos/${FORK}/git/refs/heads/main`, '-f', `sha=${BASE}`]
const CREATE = ['pr', 'create', '--repo', FORK, '--base', 'main', '--head', BRANCH,
  '--title', 'CI rehearsal only (do not merge)', '--body', 'Fork CI only. Do not merge.']

function read(status: string, open: number[], branch = 'main'): Read {
  return (args) => args[0] === 'api' ? { status, default_branch: branch } : open.map((number) => ({ number }))
}

function reads(calls: string[][], inner: Read): Read {
  return (args) => {
    calls.push(args)
    return inner(args)
  }
}

function recorder(calls: string[][], fails = false, out = ''): Run {
  return (args) => {
    calls.push(args)
    if (fails) throw new Error('422 not a fast forward')
    return out
  }
}

test('D2 ahead moves main', () => {
  const calls: string[][] = []
  forward(FORK, BASE, null, read('ahead', []), recorder(calls))
  expect(calls).toEqual([PATCH])
})

test.each(['behind', 'identical'])('D2 %s sends no PATCH', (status) => {
  const calls: string[][] = []
  forward(FORK, BASE, null, read(status, []), recorder(calls))
  expect(calls).toEqual([])
})

test('a diverged default branch is reset to base', () => {
  const calls: string[][] = []
  forward(FORK, BASE, null, read('diverged', []), recorder(calls))
  expect(calls).toEqual([[...PATCH, '-F', 'force=true']])
})

test('a failed reset propagates', () => {
  const calls: string[][] = []
  expect(() => { forward(FORK, BASE, null, read('diverged', []), recorder(calls, true)) }).toThrow('422')
  expect(calls).toEqual([[...PATCH, '-F', 'force=true']])
})

test('D2 a failed PATCH propagates', () => {
  const calls: string[][] = []
  expect(() => { forward(FORK, BASE, null, read('ahead', []), recorder(calls, true)) }).toThrow('422')
  expect(calls).toEqual([PATCH])
})

const PULL = 'repos/acme/widget/pulls/7'
const live = (body: string | null): Read => () => ({ body })

test('D1 a changed description sends one PATCH', () => {
  const got: string[][] = []
  const calls: string[][] = []
  describePr('acme/widget', 7, 'new text\n', reads(got, live('old text')), recorder(calls))
  expect(got).toEqual([['api', PULL]])
  expect(calls).toEqual([['api', '-X', 'PATCH', PULL, '-f', 'body=new text\n']])
})

test.each([['same', 'same\n'], [null, ''], [null, '\n']])('D2 live %j against %j sends no PATCH', (body, md) => {
  const calls: string[][] = []
  describePr('acme/widget', 7, md, live(body), recorder(calls))
  expect(calls).toEqual([])
})

test('D4 a failed description PATCH propagates', () => {
  expect(() => { describePr('acme/widget', 7, 'new', live('old'), recorder([], true)) }).toThrow('422')
})

const ALSO = '- Also hit on plan 1: a stop'

test('amendIssue appends the line in one PATCH', () => {
  const calls: string[][] = []
  amendIssue('acme/widget', 7, ALSO, live('the ask'), recorder(calls))
  expect(calls).toEqual([['api', '-X', 'PATCH', 'repos/acme/widget/issues/7', '-f', `body=the ask\n\n${ALSO}`]])
})

test('amendIssue sends nothing when the line is already there', () => {
  const calls: string[][] = []
  amendIssue('acme/widget', 7, ALSO, live(`the ask\n\n${ALSO}`), recorder(calls))
  expect(calls).toEqual([])
})

test('D3 an open rehearsal opens nothing and moves nothing', () => {
  const calls: string[][] = []
  rehearse(FORK, BRANCH, null, read('ahead', [15]), recorder(calls))
  expect(calls).toEqual([])
})

test('D3 no rehearsal opens one and moves nothing', () => {
  const calls: string[][] = []
  rehearse(FORK, BRANCH, null, read('ahead', []), recorder(calls))
  expect(calls).toEqual([CREATE])
})

test('D1 a master fork compares and moves master', () => {
  const asked: string[][] = []
  const calls: string[][] = []
  forward(FORK, BASE, null, reads(asked, read('ahead', [], 'master')), recorder(calls))
  expect(asked).toEqual([['api', `repos/${FORK}`], ['api', `repos/${FORK}/compare/master...${BASE}`]])
  expect(calls).toEqual([['api', '-X', 'PATCH', `repos/${FORK}/git/refs/heads/master`, '-f', `sha=${BASE}`]])
})

test('D1 openPr opens against the repo default branch', () => {
  const asked: string[][] = []
  const calls: string[][] = []
  const url = openPr(FORK, BRANCH, 'title', 'pr.md', null, reads(asked, read('ahead', [], 'master')), recorder(calls, false, 'https://x/pull/3\n'))
  expect(url).toBe('https://x/pull/3')
  expect(asked).toEqual([['api', `repos/${FORK}`]])
  expect(calls).toEqual([['pr', 'create', '--repo', FORK, '--base', 'master', '--head', BRANCH, '--title', 'title', '--body-file', 'pr.md']])
})

test('D3 openPr with no default branch opens nothing', () => {
  const calls: string[][] = []
  expect(() => openPr(FORK, BRANCH, 'title', 'pr.md', null, () => ({}), recorder(calls))).toThrow()
  expect(calls).toEqual([])
})

test('openPr with a base opens on it, reading no default branch', () => {
  const asked: string[][] = []
  const calls: string[][] = []
  openPr(FORK, BRANCH, 'title', 'pr.md', 'feat/pqc-signers', reads(asked, read('ahead', [])), recorder(calls))
  expect(asked).toEqual([])
  expect(calls).toEqual([['pr', 'create', '--repo', FORK, '--base', 'feat/pqc-signers', '--head', BRANCH, '--title', 'title', '--body-file', 'pr.md']])
})

test('D2 a master fork rehearses against master', () => {
  const calls: string[][] = []
  rehearse(FORK, BRANCH, null, read('ahead', [], 'master'), recorder(calls))
  expect(calls).toEqual([CREATE.map((a) => a === 'main' ? 'master' : a)])
})

test('D4 a repository with no default branch throws first', () => {
  const asked: string[][] = []
  const calls: string[][] = []
  expect(() => { forward(FORK, BASE, null, reads(asked, () => ({})), recorder(calls)) }).toThrow()
  expect(asked).toEqual([['api', `repos/${FORK}`]])
  expect(calls).toEqual([])
})

test('a diverged master fork resets master', () => {
  const calls: string[][] = []
  forward(FORK, BASE, null, read('diverged', [], 'master'), recorder(calls))
  expect(calls).toEqual([['api', '-X', 'PATCH', `repos/${FORK}/git/refs/heads/master`, '-f', `sha=${BASE}`, '-F', 'force=true']])
})

const PQC = 'feat/pqc-signers'

test('a named branch is compared and moved, not the default', () => {
  const asked: string[][] = []
  const calls: string[][] = []
  forward(FORK, BASE, PQC, reads(asked, read('ahead', [])), recorder(calls))
  expect(asked).toEqual([['api', `repos/${FORK}/compare/${PQC}...${BASE}`]])
  expect(calls).toEqual([['api', '-X', 'PATCH', `repos/${FORK}/git/refs/heads/${PQC}`, '-f', `sha=${BASE}`]])
})

test('a diverged named branch throws naming it', () => {
  const calls: string[][] = []
  expect(() => { forward(FORK, BASE, PQC, read('diverged', []), recorder(calls)) })
    .toThrow(`${FORK} ${PQC} has diverged from ${BASE}`)
  expect(calls).toEqual([])
})

test('a rehearsal onto a named branch opens against it', () => {
  const asked: string[][] = []
  const calls: string[][] = []
  rehearse(FORK, BRANCH, PQC, reads(asked, read('ahead', [])), recorder(calls))
  expect(asked.filter((a) => a[0] === 'api')).toEqual([])
  expect(calls).toEqual([CREATE.map((a) => a === 'main' ? PQC : a)])
})

test('fileIssue creates each label before the issue', () => {
  const calls: string[][] = []
  const url = fileIssue(FORK, 'T', 'B', ['lane:loupe', 'P1'], recorder(calls, false, 'https://x/issues/9\n'))
  expect(url).toBe('https://x/issues/9')
  expect(calls).toEqual([
    ['label', 'create', 'lane:loupe', '--repo', FORK, '--force'],
    ['label', 'create', 'P1', '--repo', FORK, '--force'],
    ['issue', 'create', '--repo', FORK, '--title', 'T', '--body-file', '-', '--label', 'lane:loupe', '--label', 'P1'],
  ])
})

test('fileIssue files nothing when a label create fails', () => {
  const calls: string[][] = []
  expect(() => fileIssue(FORK, 'T', 'B', ['lane:loupe'], recorder(calls, true))).toThrow('422')
  expect(calls).toEqual([['label', 'create', 'lane:loupe', '--repo', FORK, '--force']])
})

function apps(selection: string, repos: string[], calls: string[][]): Read {
  return (args) => {
    calls.push(args)
    return args[1]?.startsWith('orgs/') === true
      ? { installations: [{ id: 7, app_slug: 'greptile-apps', repository_selection: selection }] }
      : { repositories: repos.map((name) => ({ full_name: name })) }
  }
}

test('D4 no greptile-apps installation is not installed', () => {
  expect(installed(FORK, () => ({ installations: [{ id: 3, app_slug: 'renovate', repository_selection: 'all' }] }))).toBe('missing')
})

test('D4 all is installed after one read', () => {
  const calls: string[][] = []
  expect(installed(FORK, apps('all', [], calls))).toBe('installed')
  expect(calls).toEqual([['api', 'orgs/caliperforge/installations?per_page=100']])
})

test('D4 selected without the fork is not installed', () => {
  expect(installed(FORK, apps('selected', ['caliperforge/other'], []))).toBe('unselected')
})

test('D4 selected with the fork is installed', () => {
  const calls: string[][] = []
  expect(installed(FORK, apps('selected', ['caliperforge/other', FORK], calls))).toBe('installed')
  expect(calls[1]).toEqual(['api', 'user/installations/7/repositories?per_page=100'])
})

test('D4 selected but unreadable is unlisted', () => {
  const read: Read = (args) => {
    if (String(args[1]).startsWith('user/')) throw new Error('HTTP 403')
    return { installations: [{ id: 7, app_slug: 'greptile-apps', repository_selection: 'selected' }] }
  }
  expect(installed(FORK, read)).toBe('unlisted')
})

test('D4 selected listing failing for another reason throws', () => {
  const read: Read = (args) => {
    if (String(args[1]).startsWith('user/')) throw new Error('HTTP 502')
    return { installations: [{ id: 7, app_slug: 'greptile-apps', repository_selection: 'selected' }] }
  }
  expect(() => installed(FORK, read)).toThrow('HTTP 502')
})

test('D5 actions reads fork workflows, our own repo\'s permission', () => {
  const calls: string[][] = []
  const count = (n: number): Read => (args) => { calls.push(args); return { total_count: n } }
  expect(actions(FORK, false, count(0))).toBe(false)
  expect(actions(FORK, false, count(2))).toBe(true)
  expect(calls).toEqual([['api', `repos/${FORK}/actions/workflows`], ['api', `repos/${FORK}/actions/workflows`]])
  expect(() => actions(FORK, false, () => ({ workflows: [] }))).toThrow()
  calls.length = 0
  const permit = (enabled: boolean): Read => (args) => { calls.push(args); return { enabled, allowed_actions: 'all' } }
  expect(actions(FORK, true, permit(true))).toBe(true)
  expect(actions(FORK, true, permit(false))).toBe(false)
  expect(calls).toEqual([['api', `repos/${FORK}/actions/permissions`], ['api', `repos/${FORK}/actions/permissions`]])
  expect(() => actions(FORK, true, () => ({ total_count: 0 }))).toThrow()
})

test('heard dates the newest Greptile post on the fork', () => {
  const calls: string[][] = []
  const post = (login: string | null, at: string): unknown => ({ user: login === null ? null : { login }, created_at: at })
  const read: Read = (args) => {
    calls.push(args)
    return [post('someone', '2026-11-03T00:00:00Z'), post(null, '2026-11-02T00:00:00Z'),
      post('greptile-apps[bot]', '2026-10-26T09:00:00Z'), post('greptile-apps[bot]', '2026-10-20T09:00:00Z')]
  }
  expect(heard(FORK, read)).toBe('2026-10-26T09:00:00Z')
  expect(calls).toEqual([['api', `repos/${FORK}/issues/comments?sort=created&direction=desc&per_page=100`]])
  expect(heard(FORK, () => [post('someone', '2026-11-03T00:00:00Z'), post(null, '2026-11-02T00:00:00Z')])).toBeNull()
})

test('D7 dispatch posts the workflow on the branch', () => {
  const calls: string[][] = []
  dispatch(FORK, 'ci.yml', BRANCH, recorder(calls))
  expect(calls).toEqual([['api', '-X', 'POST', `repos/${FORK}/actions/workflows/ci.yml/dispatches`, '-f', `ref=${BRANCH}`]])
})

const ISSUE = ['issue', 'create', '--repo', FORK, '--title', 'Part 1', '--body-file', '-']
const label = (l: string): string[] => ['label', 'create', l, '--repo', FORK, '--force']

type Call = [string[], string | undefined]

function filer(calls: Call[], failing?: string): Run {
  return (args, input) => {
    calls.push([args, input])
    if (args[0] === failing) throw new Error('HTTP 403')
    return args[0] === 'issue' ? 'https://github.com/o/r/issues/7\n' : ''
  }
}

test('D1 fileIssue creates each label, then files', () => {
  const calls: Call[] = []
  fileIssue(FORK, 'Part 1', 'the body', ['lane:loupe', 'P1'], filer(calls))
  expect(calls).toEqual([
    [label('lane:loupe'), undefined],
    [label('P1'), undefined],
    [[...ISSUE, '--label', 'lane:loupe', '--label', 'P1'], 'the body'],
  ])
})

test('D2 a failed label create files no issue', () => {
  const calls: Call[] = []
  expect(() => fileIssue(FORK, 'Part 1', 'b', ['lane:loupe'], filer(calls, 'label'))).toThrow('HTTP 403')
  expect(calls).toEqual([[label('lane:loupe'), undefined]])
})

test('D3 fileIssue returns the trimmed url', () => {
  expect(fileIssue(FORK, 'Part 1', 'b', ['P1'], filer([]))).toBe('https://github.com/o/r/issues/7')
})

test('D4 no labels files with no --label', () => {
  const calls: Call[] = []
  fileIssue(FORK, 'Part 1', 'b', [], filer(calls))
  expect(calls).toEqual([[ISSUE, 'b']])
})

const throwing = (message: string): Read => () => { throw new Error(message) }

test('createRepo creates only a repo gh reads as missing', () => {
  const calls: string[][] = []
  createRepo('caliperforge/reports', () => ({}), recorder(calls))
  expect(calls).toEqual([])
  createRepo('caliperforge/reports', throwing('gh: Not Found (HTTP 404)'), recorder(calls))
  expect(calls).toEqual([['repo', 'create', 'caliperforge/reports', '--private', '--add-readme']])
})

test('createRepo rethrows any other read failure', () => {
  const calls: string[][] = []
  expect(() => { createRepo('caliperforge/reports', throwing('HTTP 403'), recorder(calls)) }).toThrow('HTTP 403')
  expect(calls).toEqual([])
})

const LARGE = `printf '"'; head -c 2097152 /dev/zero | tr '\\0' a; printf '"'`

function onPath<T>(script: string, body: () => T): T {
  const bin = mkdtempSync(join(tmpdir(), 'cf-bin-'))
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path ?? ''}`
  try { return body() } finally { process.env.PATH = path }
}

test('D1 gh parses a 2 MiB reply', () => {
  expect(onPath(LARGE, () => gh(['x']))).toHaveLength(2097152)
})

test('D2 run returns a 2 MiB reply untrimmed', () => {
  expect(onPath(LARGE, () => run(['x']))).toHaveLength(2097154)
})

test('D4 gh still throws when gh exits 1', () => {
  expect(() => onPath('exit 1', () => gh(['x']))).toThrow()
})
