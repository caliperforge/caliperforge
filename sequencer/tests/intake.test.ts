import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { tickNote } from '../../cli/brief.ts'
import { flow } from '../../cli/flow.ts'
import { WINDOW, type Read } from '../../cli/gh.ts'
import { gates } from '../../store/approvals.ts'
import { pushedRow } from '../../store/deliverables.ts'
import { ofKind, pointers } from '../../store/events.ts'
import { addRule, type Db } from '../../store/index.ts'
import { addPart, allParts } from '../../store/parts.ts'
import { addPipe, addPlan, allPlans, dropPipes, laneOff, pipeNamed, type PlanRow } from '../../store/plans.ts'
import { allTickets, recordListing } from '../../store/tickets.ts'
import { intake } from '../capture.ts'
import { tick } from '../index.ts'
import { OPERATOR } from '../workspace.ts'
import { CARRIED, stub } from './world.ts'

const schema = join(import.meta.dirname, '../../schema')

const REPO = 'caliperforge/caliperforge'

const url = (n: number): string => `https://github.com/${REPO}/issues/${String(n)}`

interface Fixture { number: number; labels: string[]; parts?: number; title?: string; body?: string; createdAt?: string; closedAt?: string }

const TWO: Fixture[] = [{ number: 40, labels: ['lane:machine'] }, { number: 41, labels: ['lane:machine', 'P2'] }]

const OPENED = '2026-09-20T09:00:00Z'

const shape = (r: Fixture) => ({ number: r.number, title: r.title ?? `issue ${String(r.number)}`, body: r.body ?? 'the ask',
  url: url(r.number), labels: r.labels.map((name) => ({ name })), createdAt: r.createdAt ?? OPENED, closedAt: r.closedAt ?? null,
  stateReason: null })

function canned(rows: Fixture[], log: string[] = [], closed: Fixture[] = []): Read {
  return (args) => {
    log.push(args.join(' '))
    const shaped = rows.map(shape)
    if (args[0] === 'pr') return []
    if (args[1] === 'list' && args[3] !== REPO) return []
    if (args[1] === 'list') return args[5] === 'closed' ? closed.map(shape) : shaped
    if (args[0] === 'api' && args[1]?.endsWith('/events?per_page=100') === true) return []
    if (args[0] === 'api') {
      const no = Number(args[1]?.split('/').at(-1))
      return { sub_issues_summary: { total: rows.find((r) => r.number === no)?.parts ?? 0 } }
    }
    const hit = shaped.find((r) => String(r.number) === args[2])
    if (args.at(-1) === 'state,comments') return { state: hit === undefined ? 'CLOSED' : 'OPEN', comments: [] }
    if (hit === undefined) throw new Error(`no fixture for ${args.join(' ')}`)
    return hit
  }
}

function piped(enabled = 1): Db {
  const db = fresh(schema)
  dropPipes(db, ['bench', 'site', 'rubin', 'fuzzrig', 'keychaindiff', 'paydesk'])
  addPipe(db, { name: 'internal', enabled, window_start: '00:00', window_end: '23:59', max_concurrent: 1 })
  return db
}

function queue(db: Db, n: number, state: PlanRow['state'] = 'queued', step = 0): void {
  addPlan(db, { pipe_id: 1, target_id: null, template: 'pr_path', state, queued_at: '2026-09-18', lane: 'machine', seat: 'typescript_specialist', origin: url(n), step })
}

const states = (db: Db): unknown[] => allPlans(db).map((p) => ({ origin: p.origin, state: p.state }))

let root = ''
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'cf-intake-')) })

test('D1: each lane issue on a live home is queued with its ask', () => {
  const db = piped()
  intake(db, root, canned(TWO))
  expect(allPlans(db).map((p) => ({ id: p.id, origin: p.origin, state: p.state, priority: p.priority }))).toEqual([
    { id: 1, origin: url(40), state: 'queued', priority: 1 },
    { id: 2, origin: url(41), state: 'queued', priority: 2 },
  ])
  for (const id of [1, 2]) expect(existsSync(join(root, '.cf/work', String(id), 'ask.md'))).toBe(true)
  expect(ofKind(db, 'filed').map((e) => e.actor)).toEqual(['intake', 'intake'])
})

test('D2: the same list again adds, views and rewrites nothing', () => {
  const db = piped()
  intake(db, root, canned(TWO))
  const ask = join(root, '.cf/work/1/ask.md')
  writeFileSync(ask, 'edited')
  const log: string[] = []
  intake(db, root, canned(TWO, log))
  expect(allPlans(db).length).toBe(2)
  expect(log.filter((l) => l.startsWith('issue view'))).toEqual([])
  expect(readFileSync(ask, 'utf8')).toBe('edited')
})

test('D3: a delisted queued plan halts; a running one does not', () => {
  const db = piped()
  queue(db, 50)
  queue(db, 51, 'running')
  queue(db, 52, 'blocked_on_ceo')
  intake(db, root, canned([]))
  expect(states(db)).toEqual([
    { origin: url(50), state: 'halted' },
    { origin: url(51), state: 'running' },
    { origin: url(52), state: 'blocked_on_ceo' },
  ])
})

test('haltSays: a halt logs its reason and flow lists it', () => {
  const db = piped()
  queue(db, 50)
  intake(db, root, canned([]))
  const why = `${url(50)} is closed or has lost its lane label`
  expect(ofKind(db, 'halted')).toEqual([{ plan: 1, kind: 'halted', actor: 'tick', outcome: 'refuse', message: why }])
  expect(flow(db, root, new Date('2026-09-29T12:00:00Z'))).toContain(`plan 1\thalted: ${why}\tcf return 1\n`)
})

test('D4: an issue a part of a split names is not adopted', () => {
  const db = piped()
  queue(db, 30, 'done')
  addPart(db, { parent: 1, n: 0, url: url(40), title: 'part', body: 'the part' })
  intake(db, root, canned(TWO))
  expect(states(db)).toEqual([{ origin: url(30), state: 'done' }, { origin: url(41), state: 'queued' }])
})

test('D4: a lane with its pipe off or missing is left unlisted', () => {
  const bare = fresh(schema)
  dropPipes(bare, ['bench', 'site', 'rubin', 'fuzzrig', 'keychaindiff', 'paydesk'])
  for (const db of [piped(0), bare]) {
    laneOff(db, Number(pipeNamed(db, 'comms')?.id))
    const log: string[] = []
    intake(db, root, canned(TWO, log))
    expect(log).toEqual([])
    expect(allPlans(db).length).toBe(0)
  }
})

test('1437 D5: a fresh schema lists the rubin home', () => {
  const log: string[] = []
  intake(fresh(schema), root, canned([], log))
  expect(log.some((l) => l.startsWith('issue list --repo caliperforge/vo-conformance '))).toBe(true)
})

test('D4: a read that throws halts no plan and names the repo', () => {
  const db = piped()
  queue(db, 50)
  const read: Read = (args) => {
    if (args[3] === REPO) throw new Error('gh is down')
    return []
  }
  expect(intake(db, root, read)).toEqual([`${REPO}: gh is down`])
  expect(states(db)).toEqual([{ origin: url(50), state: 'queued' }])
  expect(ofKind(db, 'swallowed')).toEqual([{ plan: null, kind: 'swallowed', actor: 'intake', outcome: 'pass', message: `${REPO}: gh is down` }])
})

const OFF = new Error(`the '${REPO}' repository has disabled issues`)

const TLS = new Error('Post "https://api.github.com/graphql": net/http: TLS handshake timeout')

const failing = (error: Error | null, log: string[] = []): Read => (args) => {
  log.push(args.join(' '))
  if (error !== null && args[3] === REPO) throw error
  return canned([])(args)
}

const swallowed = (db: Db): string[] => ofKind(db, 'swallowed').map((e) => e.message)

test('an issues-off home is logged once; other homes still list', () => {
  const db = piped()
  const log: string[] = []
  for (let i = 0; i < 5; i++) expect(intake(db, root, failing(OFF, log))).toEqual([`${REPO}: issues are turned off`])
  expect(swallowed(db)).toEqual([`${REPO}: issues are turned off`])
  expect(log.filter((l) => l.startsWith('issue list --repo caliperforge/ledger-rig --state open'))).toHaveLength(5)
  expect(intake(db, root, failing(TLS))).toEqual([`${REPO}: ${TLS.message}`])
  expect(swallowed(db)).toEqual([`${REPO}: issues are turned off`, `${REPO}: ${TLS.message}`])
})

test('a failing home logs once a spell; a listing ends the spell', () => {
  const db = piped()
  for (let i = 0; i < 5; i++) intake(db, root, failing(TLS))
  intake(db, root, failing(null))
  intake(db, root, failing(TLS))
  expect(swallowed(db)).toHaveLength(2)
  expect(ofKind(db, 'back').map((e) => ({ actor: e.actor, message: e.message }))).toEqual([{ actor: 'intake', message: REPO }])
})

test('two intake passes at once log one swallowed for the spell', () => {
  const db = piped()
  let threw = false
  let raced = false
  const read: Read = (args) => {
    try {
      return failing(TLS)(args)
    } catch (error) {
      threw = true
      throw error
    }
  }
  const racing = new Proxy(db, {
    get: (target, key) => {
      if (key === 'prepare') {
        return (sql: string) => {
          if (threw && !raced && sql.includes('INSERT INTO events')) {
            raced = true
            intake(db, root, failing(TLS))
          }
          return target.prepare(sql)
        }
      }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
  intake(racing, root, read)
  expect(swallowed(db)).toEqual([`${REPO}: ${TLS.message}`])
})

test('a throwing parent read skips and names that issue alone', () => {
  const db = piped()
  const read = canned(TWO)
  const lines = intake(db, root, (args) => {
    if (args[1] === `repos/${REPO}/issues/40`) throw new Error('HTTP 502\nbody')
    return read(args)
  })
  expect(lines).toEqual([`${REPO}#40: HTTP 502`])
  expect(states(db)).toEqual([{ origin: url(41), state: 'queued' }])
  expect(allTickets(db).filter((t) => t.parent === 40)).toEqual([])
  expect(ofKind(db, 'swallowed')).toEqual([{ plan: null, kind: 'swallowed', actor: 'intake', outcome: 'pass', message: `${REPO}#40: HTTP 502` }])
})

test('D4: a list exactly WINDOW long halts no plan', () => {
  const db = piped()
  queue(db, 50)
  const full = [...Array(WINDOW).keys()].map((i) => ({ number: 1000 + i, labels: ['bug'] }))
  intake(db, root, canned(full))
  expect(states(db)).toEqual([{ origin: url(50), state: 'queued' }])
})

test('D5: the tick lists issues only when handed a reader', async () => {
  const db = piped()
  const now = new Date('2026-09-29T12:00:00Z')
  await tick(db, root, stub(CARRIED), now)
  expect(allPlans(db).length).toBe(0)
  const log: string[] = []
  await tick(db, root, stub(CARRIED), now, undefined, undefined, 0, (args) => {
    log.push(args.join(' '))
    throw new Error('gh is down')
  })
  expect(log).toEqual([`issue list --repo ${REPO} --state open --limit ${String(WINDOW)} --json number,title,body,url,labels,createdAt,closedAt,stateReason`,
    `issue list --repo caliperforge/ledger-rig --state open --limit ${String(WINDOW)} --json number,title,body,url,labels,createdAt,closedAt,stateReason`,
    `issue list --repo caliperforge/comms --state open --limit ${String(WINDOW)} --json number,title,body,url,labels,createdAt,closedAt,stateReason`,
    `issue list --repo caliperforge/site --state open --limit ${String(WINDOW)} --json number,title,body,url,labels,createdAt,closedAt,stateReason`,
    'search issues --owner caliperforge --state open --limit 100 --json number,title,url,repository,labels'])
  const sink: string[] = []
  await tick(db, root, stub(CARRIED), now, undefined, undefined, 0, () => { throw new Error('gh is down') }, undefined, undefined, sink)
  expect(tickNote([], [], sink)).toContain(`${REPO}: gh is down`)
})

test('#260: sub-issues make a parent; only its parts are adopted', () => {
  const db = piped()
  intake(db, root, canned([{ number: 85, labels: ['lane:machine'], parts: 3 }, { number: 121, labels: ['lane:machine'] }]))
  expect(states(db)).toEqual([{ origin: url(121), state: 'queued' }])
})

test('#260: a parent split by hand in part titles is not adopted', () => {
  const db = piped()
  intake(db, root, canned([{ number: 85, labels: ['lane:machine'] },
    { number: 121, labels: ['lane:machine'], title: '85a: each changed declaration whole' }]))
  expect(states(db)).toEqual([{ origin: url(121), state: 'queued' }])
})

test('D3: a part\'s COO-filed parts join its plan, not their own', () => {
  const db = piped()
  queue(db, 200, 'done')
  queue(db, 223, 'blocked_on_ceo')
  addPart(db, { parent: 1, n: 0, url: url(223), title: 'part', body: 'the part', plan: 2 })
  intake(db, root, canned([{ number: 280, labels: ['lane:machine'], title: '223a: first' },
    { number: 281, labels: ['lane:machine'], title: '223b: second' }]))
  expect(allParts(db).filter((p) => p.parent === 2).map((p) => ({ n: p.n, url: p.url, plan: p.plan }))).toEqual([
    { n: 0, url: url(280), plan: 3 },
    { n: 1, url: url(281), plan: null },
  ])
  expect(states(db)).toEqual([
    { origin: url(200), state: 'done' },
    { origin: url(223), state: 'blocked_on_ceo' },
    { origin: url(280), state: 'queued' },
  ])
  expect(readFileSync(join(root, '.cf/work/3/ask.md'), 'utf8')).toBe('# 223a: first\n\nthe ask')
})

const FIVE: Fixture[] = [
  { number: 40, labels: ['lane:machine', 'P2'] },
  { number: 121, labels: ['lane:machine', 'P1'], title: '85a: each changed declaration whole', body: 'After: #120' },
  { number: 85, labels: ['lane:machine', 'P1'], parts: 3 },
  { number: 70, labels: ['lane:machine'] },
]

function ticket(db: Db, n: number): void {
  recordListing(db, REPO, [shape({ number: n, labels: ['lane:machine'], title: 'earlier' })], false)
}

const tickets = (db: Db): unknown[] => allTickets(db).map((t) =>
  ({ number: t.number, title: t.title, lane: t.lane, priority: t.priority, after: t.after, parent: t.parent }))

const RECORDED = [
  { number: 40, title: 'issue 40', lane: 'machine', priority: 2, after: null, parent: null },
  { number: 70, title: 'issue 70', lane: 'machine', priority: null, after: null, parent: null },
  { number: 85, title: 'issue 85', lane: 'machine', priority: 1, after: null, parent: null },
  { number: 121, title: '85a: each changed declaration whole', lane: 'machine', priority: 1, after: '[120]', parent: 85 },
]

function five(): Db {
  const db = piped()
  queue(db, 40)
  ticket(db, 60)
  intake(db, root, canned(FIVE))
  return db
}

test('D1: a listed lane issue is a ticket; a closed one is gone', () => {
  expect(tickets(five())).toEqual(RECORDED)
})

test('D2: an unlabelled issue loses its ticket even at WINDOW', () => {
  const db = piped()
  ticket(db, 50)
  intake(db, root, canned([...Array(WINDOW).keys()].map((i) => ({ number: 50 + i, labels: ['bug'] }))))
  expect(tickets(db)).toEqual([])
})

test('D3: a WINDOW-long list drops no ticket missing from it', () => {
  const db = piped()
  ticket(db, 50)
  intake(db, root, canned([...Array(WINDOW).keys()].map((i) => ({ number: 1000 + i, labels: i === 0 ? ['lane:machine'] : ['bug'] }))))
  expect(allTickets(db).map((t) => ({ number: t.number }))).toEqual([{ number: 50 }, { number: 1000 }])
})

test('D4: two P labels leave it unpriced; its repo still queues', () => {
  const db = piped()
  intake(db, root, canned([{ number: 40, labels: ['lane:machine', 'P1', 'P2'] }, { number: 41, labels: ['lane:machine'] }]))
  expect(allTickets(db).map((t) => ({ number: t.number, priority: t.priority }))).toEqual([
    { number: 40, priority: null },
    { number: 41, priority: null },
  ])
  expect(states(db)).toEqual([{ origin: url(41), state: 'queued' }])
})

test('D5: recording the tickets queues only what add made', () => {
  const db = five()
  expect(states(db)).toEqual([
    { origin: url(40), state: 'queued' },
    { origin: url(121), state: 'queued' },
    { origin: url(70), state: 'queued' },
  ])
  expect(allParts(db).length).toBe(0)
})

test('D6: the same listing again leaves the same tickets', () => {
  const db = five()
  intake(db, root, canned(FIVE))
  expect(tickets(db)).toEqual(RECORDED)
})

function waiting(): Db {
  const db = piped()
  queue(db, 30, 'done')
  addPart(db, { parent: 1, n: 0, url: url(53), title: '30a: first', body: 'the part' })
  addPart(db, { parent: 1, n: 1, url: url(54), title: '30b: second', body: 'After: #53' })
  return db
}

const B: Fixture = { number: 54, labels: ['lane:machine'], title: '30b: second', body: 'After: #53' }

const unblocked = (db: Db): unknown[] => ofKind(db, 'unblocked').map(({ plan, message }) => ({ plan, message }))

const waits = (db: Db): unknown => ({ plan: allParts(db).find((p) => p.n === 1)?.plan })

test('D1: a part whose After: closed is queued as its parent\'s', () => {
  const db = waiting()
  intake(db, root, canned([B]))
  const kin = allPlans(db).map((p) => ({ pipe_id: p.pipe_id, lane: p.lane, seat: p.seat, priority: p.priority }))
  expect(kin[1]).toEqual(kin[0])
  expect(states(db)).toEqual([{ origin: url(30), state: 'done' }, { origin: url(54), state: 'queued' }])
  expect(waits(db)).toEqual({ plan: 2 })
  expect(readFileSync(join(root, '.cf/work/2/ask.md'), 'utf8')).toBe('# 30b: second\n\nAfter: #53')
  expect(unblocked(db)).toEqual([{ plan: 2, message: '#53 closed' }])
})

test('D2: a part whose After: is still open is not queued', () => {
  for (const labels of [['lane:machine'], ['bug']]) {
    const db = waiting()
    intake(db, root, canned([{ number: 53, labels, title: '30a: first' }, B]))
    expect(waits(db)).toEqual({ plan: null })
    expect(states(db)).toEqual([{ origin: url(30), state: 'done' }])
  }
})

test('D3: a repeat listing adds no plan and no unblocked event', () => {
  const db = waiting()
  intake(db, root, canned([B]))
  intake(db, root, canned([B]))
  expect(allPlans(db).filter((p) => p.origin === url(54)).length).toBe(1)
  expect(unblocked(db)).toHaveLength(1)
})

test('D4: a list exactly WINDOW long queues no part', () => {
  const db = waiting()
  intake(db, root, canned([B, ...[...Array(WINDOW - 1).keys()].map((i) => ({ number: 1000 + i, labels: ['bug'] }))]))
  expect(waits(db)).toEqual({ plan: null })
})

const A: Fixture = { number: 300, labels: ['lane:machine'] }

const HAND: Fixture = { number: 301, labels: ['lane:machine'], body: 'After: #300' }

test('D1: a hand-filed ticket on an open After: records a wait', () => {
  const db = piped()
  intake(db, root, canned([A, HAND]))
  expect(states(db)).toEqual([{ origin: url(300), state: 'queued' }])
  expect(allTickets(db).find((t) => t.number === 301)).toMatchObject({ after: '[300]' })
})

test('D2: once its After: is delisted, the held ticket queues', () => {
  const db = piped()
  intake(db, root, canned([A, HAND]))
  intake(db, root, canned([HAND]))
  expect(states(db)).toEqual([{ origin: url(300), state: 'halted' }, { origin: url(301), state: 'queued' }])
  expect(existsSync(join(root, '.cf/work/2/ask.md'))).toBe(true)
})

test('D3: an After: issue missing from a whole list holds nothing', () => {
  const db = piped()
  intake(db, root, canned([HAND]))
  expect(states(db)).toEqual([{ origin: url(301), state: 'queued' }])
})

test('D4: a WINDOW-long list holds a ticket with After: absent', () => {
  const db = piped()
  intake(db, root, canned([HAND, ...[...Array(WINDOW - 1).keys()].map((i) => ({ number: 1000 + i, labels: ['bug'] }))]))
  expect(states(db)).toEqual([])
})

test('D5: a held ticket listed again still gets no plan', () => {
  const db = piped()
  intake(db, root, canned([A, HAND]))
  intake(db, root, canned([A, HAND]))
  expect(states(db)).toEqual([{ origin: url(300), state: 'queued' }])
})

const BOTH: Fixture = { number: 303, labels: ['lane:machine'], body: 'After: #300, #302' }

test('D5: a ticket After: two issues queues once both are delisted', () => {
  const db = piped()
  intake(db, root, canned([{ number: 302, labels: ['lane:machine'] }, BOTH]))
  expect(states(db)).toEqual([{ origin: url(302), state: 'queued' }])
  intake(db, root, canned([BOTH]))
  expect(states(db)).toEqual([{ origin: url(302), state: 'halted' }, { origin: url(303), state: 'queued' }])
})

function pushed(db: Db, plans: number[]): void {
  addRule(db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: '0'.repeat(64), loaded_at: '2026-09-25' })
  for (const plan of plans) {
    pushedRow(db, { plan, step: 7, seat: 'typescript_specialist', diff_digest: 'd'.repeat(64),
      evidence: 'https://github.com/caliperforge/caliperforge/commit/abc' }, gates(db, plan, 'd'.repeat(64)))
  }
}

test('#257: a pushed running plan whose issue closed is done', () => {
  const db = piped()
  queue(db, 60, 'blocked_on_ceo')
  queue(db, 61, 'running')
  queue(db, 62, 'blocked_on_ceo')
  pushed(db, [1, 2])
  intake(db, root, canned([]))
  expect(states(db)).toEqual([
    { origin: url(60), state: 'done' },
    { origin: url(61), state: 'done' },
    { origin: url(62), state: 'blocked_on_ceo' },
  ])
})

const SHUT = '2026-09-25T10:00:00Z'

const CLOSED: Fixture = { number: 90, labels: ['lane:machine'], createdAt: '2026-09-25T09:00:00Z', closedAt: SHUT }

test('D1: an issue closed between ticks keeps both times and row', () => {
  const db = piped()
  intake(db, root, canned([{ number: 60, labels: ['lane:machine'] }]))
  intake(db, root, canned([], [], [CLOSED, { number: 60, labels: ['lane:machine'], closedAt: SHUT }]))
  expect(allTickets(db).map((t) => ({ number: t.number, opened_at: t.opened_at, closed_at: t.closed_at }))).toEqual([
    { number: 60, opened_at: OPENED, closed_at: SHUT },
    { number: 90, opened_at: '2026-09-25T09:00:00Z', closed_at: SHUT },
  ])
})

test('D2: kind is fix for a fix label, build without one', () => {
  const db = piped()
  intake(db, root, canned([{ number: 40, labels: ['lane:machine', 'fix'] }], [], [{ ...CLOSED, number: 41 }]))
  expect(allTickets(db).map((t) => ({ number: t.number, kind: t.kind }))).toEqual([
    { number: 40, kind: 'fix' },
    { number: 41, kind: 'build' },
  ])
})

test('D3: an issue only in the closed listing changes nothing', () => {
  const db = waiting()
  queue(db, 300)
  intake(db, root, canned([HAND], [], [{ ...A, closedAt: SHUT }, { ...B, closedAt: SHUT }, CLOSED]))
  expect(waits(db)).toEqual({ plan: null })
  expect(states(db)).toEqual([
    { origin: url(30), state: 'done' },
    { origin: url(300), state: 'halted' },
    { origin: url(301), state: 'queued' },
  ])
})

test('D1-D3: a closed step 8 plan is done if pushed, else halted', () => {
  const db = piped()
  queue(db, 70, 'queued', 8)
  queue(db, 71, 'queued', 8)
  queue(db, 72, 'queued', 8)
  pushed(db, [1, 3])
  intake(db, root, canned([{ number: 72, labels: ['lane:machine'] }]))
  expect(states(db)).toEqual([
    { origin: url(70), state: 'done' },
    { origin: url(71), state: 'halted' },
    { origin: url(72), state: 'queued' },
  ])
})

const PULL = `https://github.com/${REPO}/pull/77`

function mend(answers: Record<string, unknown>, log: string[] = []): Read {
  const read = canned([], log)
  return (args) => {
    const key = args.slice(0, 2).join(' ')
    if (!(key in answers)) return read(args)
    log.push(args.join(' '))
    if (answers[key] instanceof Error) throw answers[key]
    return answers[key]
  }
}

function mended(read: Read): Db {
  const db = piped()
  queue(db, 50)
  intake(db, root, read)
  return db
}

const HALTED = [{ origin: url(50), state: 'halted' }]

test('D1: a merged PR saying Fixes #50 closes the plan done', () => {
  const db = mended(mend({ 'pr list': [{ url: PULL, title: 'mend it', body: 'Fixes #50' }] }))
  expect(states(db)).toEqual([{ origin: url(50), state: 'done' }])
  expect(ofKind(db, 'close', 'halted')).toEqual([{ plan: 1, kind: 'close', actor: 'tick', outcome: 'pass', message: `fixed by ${PULL}` }])
  expect(pointers(db, 'close')).toEqual([PULL])
})

test('D2: a closed issue with no fixing PR still halts', () => {
  const db = mended(mend({}))
  expect(states(db)).toEqual(HALTED)
  expect(ofKind(db, 'halted').map((e) => e.message)).toEqual([`${url(50)} is closed or has lost its lane label`])
})

test('D3: an operator note naming a merged PR closes it done', () => {
  for (const [mergedAt, state] of [['2026-10-01T09:00:00Z', 'done'], [null, 'halted']] as const) {
    const db = mended(mend({ 'issue view': { state: 'CLOSED', comments: [{ author: { login: OPERATOR }, body: `fixed by hand in ${PULL}` }] },
      'pr view': { url: PULL, mergedAt } }))
    expect(states(db)).toEqual([{ origin: url(50), state }])
    expect(pointers(db, 'close')).toEqual(mergedAt === null ? [] : [PULL])
  }
})

test('D4: a bare #50 or Fixes #500 is no fix; the plan halts', () => {
  for (const body of ['see #50', 'Fixes #500']) {
    expect(states(mended(mend({ 'pr list': [{ url: PULL, title: 'mend it', body }] })))).toEqual(HALTED)
  }
})

test('D1: an open issue off its lane stays queued; no PR is read', () => {
  const log: string[] = []
  expect(states(mended(canned([{ number: 50, labels: ['bug'] }], log)))).toEqual([{ origin: url(50), state: 'queued' }])
  expect(log.filter((l) => l.startsWith('pr '))).toEqual([])
})

test('D6: a mend read that throws keeps the plan queued', () => {
  const db = piped()
  queue(db, 50)
  expect(intake(db, root, mend({ 'pr list': new Error('HTTP 502\nbody') }))).toEqual([`${url(50)}: HTTP 502`])
  expect(states(db)).toEqual([{ origin: url(50), state: 'queued' }])
  expect(ofKind(db, 'swallowed')).toEqual([{ plan: 1, kind: 'swallowed', actor: 'halt', outcome: 'pass', message: 'HTTP 502' }])
})

test('D2: the open-issue race is logged once, then the plan lists', () => {
  const db = piped()
  queue(db, 50)
  for (let i = 0; i < 2; i++) intake(db, root, canned([{ number: 50, labels: [] }]))
  expect(ofKind(db, 'swallowed').filter((e) => e.actor === 'halt').length).toBe(1)
  intake(db, root, canned([{ number: 50, labels: ['lane:machine'] }]))
  expect(states(db)).toEqual([{ origin: url(50), state: 'queued' }])
})

test('an issue labelled only lane:research files no plan', () => {
  const db = piped()
  intake(db, root, canned([{ number: 500, labels: ['lane:research'] }]))
  expect(allPlans(db)).toEqual([])
})
