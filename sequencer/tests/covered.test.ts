import { expect, test } from 'vitest'
import type { Read } from '../../cli/gh.ts'
import { refused } from '../../store/refusals.ts'
import { covered } from '../covered.ts'
import { SELF } from '../workspace.ts'
import { internalPlan, plan, world } from './world.ts'

const now = new Date('2026-11-14T12:00:00.000Z')
const TITLE = '`powered()` drops the floor'
const url = (n: number) => `https://github.com/${SELF}/issues/${String(n)}`

const issue = (n: number, title = `t${String(n)}`, sha?: string, stateReason: string | null = null) => ({ number: n, title, body: '', url: url(n),
  closedAt: '2026-11-10T08:00:00Z', stateReason, comments: { nodes: sha === undefined ? [] : [{ body: `landed on main as ${sha}` }] } })

type Node = ReturnType<typeof issue>

/** 250 closed issues in pages of 100, 100 and 50, one landed per page; `last` closes page 3. */
function pages(last: Node): Node[][] {
  const at = (from: number, size: number) => [...Array(size).keys()].map((i) => issue(from + i))
  return [[issue(1, 't1', 'aaaaaaa'), ...at(2, 99)], [issue(101, 't101', 'bbbbbbb'), ...at(102, 99)], [...at(201, 49), last]]
}

function searched(served: Node[][], open: object[] = [], more = false) {
  const reads: string[][] = []
  const read: Read = (args) => {
    if (args[0] !== 'api') return open
    reads.push(args)
    const after = args.find((a) => a.startsWith('after='))
    const at = after === undefined ? 0 : Number(after.slice('after=c'.length))
    return { data: { search: { pageInfo: { hasNextPage: more || at < served.length - 1, endCursor: `c${String(at + 1)}` }, nodes: served[at] } } }
  }
  return { read, reads }
}

const cover = (read: Read, title = TITLE, body = 'body') => {
  const { db, root } = world()
  return covered(db, root, null, SELF, title, body, now, read)
}

test('a landed match on the third page of closed issues is landed', () => {
  const { read, reads } = searched(pages(issue(250, TITLE, '4cb0e875')))
  expect(cover(read)).toMatchObject({ verdict: 'landed', no: 250, url: url(250), sha: '4cb0e875', closed: '2026-11-10T08:00:00Z',
    open: 0, landed: 3 })
  expect(reads.map((r) => r.find((a) => a.startsWith('after=')))).toEqual([undefined, 'after=c1', 'after=c2'])
})

test('a draft naming a closed ticket lands, a longer number not', () => {
  const { read } = searched([[issue(250, 'powered() keeps the floor', '4cb0e875')]])
  expect(cover(read, TITLE, 'follows #250')).toMatchObject({ verdict: 'landed', no: 250, sha: '4cb0e875' })
  expect(cover(read, TITLE, `follows ${url(250)}`)).toMatchObject({ verdict: 'landed', no: 250 })
  expect(cover(read, TITLE, 'follows #2500')).toMatchObject({ verdict: 'filed', landed: 1 })
})

test('a shared code token covers when open but does not land', () => {
  const open = [{ number: 7, title: 'powered() keeps the floor', body: '', url: url(7) }]
  const { read } = searched([[issue(9, 'powered() keeps the floor', '4cb0e875')]], open)
  expect(cover(read)).toMatchObject({ verdict: 'open', no: 7, landed: 1 })
})

test('a closed ticket sharing only words is not landed', () => {
  const closed = { ...issue(2223, 'Review findings reach the inbox, not as public GitHub comments', undefined, 'COMPLETED'),
    body: 'A finding on an outside PR goes to the operator inbox; nothing is posted to the PR thread.' }
  const { read } = searched([[closed]])
  expect(cover(read, 'GitHub reads in plan add stop at the first 100 closed issues',
    'A closed ticket past the first page is never compared, so a landed fix is filed again.')).toMatchObject({ verdict: 'filed', landed: 1 })
  expect(cover(read, 'GitHub rate limits on intake crash the tick instead of waiting',
    'Seen while filing #2264: a 403 from the search API ends the tick.')).toMatchObject({ verdict: 'filed', landed: 1 })
})

test('250 closed issues with no match leave the draft filed', () => {
  expect(cover(searched(pages(issue(250))).read)).toMatchObject({ verdict: 'filed', open: 0, landed: 2 })
})

test('250 closed issues with no match find the covering open one', () => {
  const open = [{ number: 7, title: 'powered() applies the floor', body: '', url: url(7) }]
  expect(cover(searched(pages(issue(250)), open).read)).toMatchObject({ verdict: 'open', no: 7, url: url(7), plan: null, open: 1, landed: 2 })
})

test('a tenth page with a next page throws after ten reads', () => {
  const { read, reads } = searched([...Array(10).keys()].map((p) => [...Array(100).keys()].map((i) => issue(p * 100 + i + 1))), [], true)
  expect(() => cover(read)).toThrow(`gh issue list on ${SELF} hit its cap of 100; issues past it are unread`)
  expect(reads).toHaveLength(10)
})

const SOLANA = 'solana-score toolchain setup fails on the build host: agave-install init exits 1 for every pinned Solana version and no solana binary exists'

function solana(stateReason: string, sha?: string) {
  const { db, root } = world()
  internalPlan(db, root, 5)
  refused(db, { plan: 5, step: 3, fingerprint: 'f'.repeat(64), diff: null, span: 'answer.md:21' })
  const closed = { ...issue(2155, 'measure finds no solana on PATH', sha, stateReason), body: 'spans:\n- answer.md:27\n- answer.md:21' }
  return covered(db, root, plan(db, 5), SELF, SOLANA, 'body', now, searched([[closed]]).read)
}

test('a ticket closed as completed with no commit is landed', () => {
  expect(solana('COMPLETED')).toMatchObject({ verdict: 'landed', no: 2155, sha: null, closed: '2026-11-10T08:00:00Z', landed: 1 })
})

test.each(['NOT_PLANNED', 'DUPLICATE'])('a ticket closed %s with no commit is not landed', (reason) => {
  expect(solana(reason)).toMatchObject({ verdict: 'filed', landed: 0 })
})

test.each(['COMPLETED', 'NOT_PLANNED', 'DUPLICATE'])('a landed comment keeps its sha when closed %s', (reason) => {
  expect(solana(reason, '4cb0e875')).toMatchObject({ verdict: 'landed', no: 2155, sha: '4cb0e875', landed: 1 })
})
