import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer, Socket } from 'node:net'
import { join } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import { expect, test } from 'vitest'
import type { Packet } from '../../providers/kind.ts'
import { eventsAfter, eventsOf, logged } from '../../store/events.ts'
import { enable } from '../../store/lanes.ts'
import { end, rewind } from '../../store/plans.ts'
import { refusalRows } from '../../store/refusals.ts'
import { at } from '../../templates/pr-path.ts'
import { tick } from '../index.ts'
import { HELD, thrown } from '../settle.ts'
import { checkout, planDir } from '../workspace.ts'
import { cut } from './bases.ts'
import { REGISTRY } from './drifting.ts'
import { drift } from '../drift.ts'
import { guard, reached, swept } from './sockets.ts'
import { approve, CARRIED, plan, stub, watched, world } from './world.ts'

const FETCH = "Command failed: git fetch --no-tags origin +main:refs/remotes/origin/main\nfatal: unable to access 'https://github.com/caliperforge/caliperforge.git/': Could not resolve host: github.com"

test('offline throw holds the step', () => {
  expect(thrown(at(3), FETCH)).toMatchObject({ outcome: 'pass', held: true, spans: ['offline'] })
  expect(thrown(at(2), 'getaddrinfo ENOTFOUND api.anthropic.com')).toMatchObject({ held: true })
})

test('a locked store holds the step', () => {
  const out = thrown(at(4), 'database is locked')
  expect(out).toMatchObject({ outcome: 'pass', held: true, spans: ['locked'] })
  expect(out.note.endsWith(HELD)).toBe(true)
})

test('an api_error stop holds the step', async () => {
  const w = world()
  approve(w.db, w.target)
  const inner = stub(CARRIED)
  const down = { ...inner, fire: async (packet: Packet) => {
    const out = await inner.fire(packet)
    return packet.tools.includes('Write') ? { ...out, ended: 'stopped' as const, exit: 1, stop_reason: 'api_error' } : out
  } }
  const fired = await tick(w.db, w.root, down, undefined, undefined, watched([], w.root, 1), 5)
  expect(fired.at(-1)).toMatchObject({ step: 2, held: true })
  expect(plan(w.db, 1)).toMatchObject({ step: 2, state: 'running' })
  expect(refusalRows(w.db, 1)).toEqual([])
})

async function reviewThrows(message: string, throws = Infinity): Promise<{ w: ReturnType<typeof world>; fired: unknown; reviews: number }> {
  const w = world()
  approve(w.db, w.target)
  const wire = watched([], w.root, 1)
  for (let at = 0; at < 4; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  const inner = stub(CARRIED)
  let reviews = 0
  const throwing = { ...inner, fire: async (packet: Packet) => {
    if (!packet.tools.includes('Write') && (reviews += 1) <= throws) throw new Error(message)
    return inner.fire(packet)
  } }
  return { w, fired: (await tick(w.db, w.root, throwing))[0], reviews }
}

test('a locked store during review holds step 4', async () => {
  const { w, fired, reviews } = await reviewThrows('database is locked')
  expect(fired).toMatchObject({ step: 4, held: true, spans: ['locked'] })
  expect(plan(w.db, 1)).toMatchObject({ step: 4, state: 'running' })
  expect(refusalRows(w.db, 1)).toEqual([])
  expect(reviews).toBe(1)
})

test('any other review throw still refuses', async () => {
  const { fired, reviews } = await reviewThrows('boom')
  expect(fired).toMatchObject({ step: 4, outcome: 'refuse', spans: ['reviewers.verdict_fence'] })
  expect(reviews).toBe(2)
})

test('a review that throws once is fired again', async () => {
  const { w, fired, reviews } = await reviewThrows('boom', 1)
  expect(reviews).toBe(2)
  expect(fired).toMatchObject({ step: 4, outcome: 'pass' })
  expect(fired).not.toHaveProperty('held')
  expect(eventsOf(w.db, 1, at(4).name).filter((e) => e.outcome === 'refuse' && e.message.includes('reviewers.verdict_fence'))).toEqual([])
})

test('1567a D4 a thrown step logs swallowed, a lock does not', async () => {
  const w = world()
  approve(w.db, w.target)
  await tick(w.db, w.root, stub(CARRIED))
  const [fired] = await tick(w.db, w.root, { ...stub(CARRIED), fire: () => Promise.reject(new Error('boom')) })
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['threw: boom'] })
  expect(eventsOf(w.db, 1, 'swallowed')).toEqual([{ actor: 'made', outcome: 'pass', message: 'boom' }])
  expect(eventsOf((await reviewThrows('database is locked')).w.db, 1, 'swallowed')).toEqual([])
})

test('1567a D3 a failed checkout logs swallowed', async () => {
  const w = world()
  approve(w.db, w.target)
  await tick(w.db, w.root, stub(CARRIED))
  writeFileSync(join(planDir(w.root, 1), 'src'), '')
  const [fired] = await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1))
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', state: 'running', spans: ['acme/widget'] })
  const swallowed = eventsOf(w.db, 1, 'swallowed')
  expect(swallowed.map((e) => e.actor)).toEqual(['workspace'])
  expect(swallowed[0]?.message).toContain('EEXIST')
})

const GPG = 'Command failed: git commit -S\ngpg: Note: database_open 134217901 waiting for lock (held by 98937) ...\ngpg: keydb_search failed: Operation timed out\ngpg: signing failed: Operation timed out'

test('a gpg key database lock asks a person', () => {
  const out = thrown(at(6), GPG)
  expect(out).toMatchObject({ outcome: 'needs_ceo', spans: ['gpg'], message: GPG })
  expect(out.note).toMatch(/^step 6 ready: gpg waited on a key database lock held by pid 98937 \((running|gone)\); likely ~\/\.gnupg\/public-keys\.d\/pubring\.db\.lock$/)
})

test('1558b D1 a kernel step throw is a machine fault', () => {
  expect(thrown(at(3), 'spawnSync gh ENOBUFS')).toMatchObject({ outcome: 'needs_ceo',
    spans: ['machine_fault', 'threw: spawnSync gh ENOBUFS'], note: 'step 3 rails threw: spawnSync gh ENOBUFS' })
})

test('1558b D2 a rails throw asks the director once', { timeout: 60_000 }, async () => {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  approve(w.db, 1)
  rewind(w.db, 1, 3)
  const [fired] = await tick(w.db, w.root, stub(CARRIED))
  expect(plan(w.db, 1)).toMatchObject({ step: 3, state: 'blocked_on_ceo' })
  expect(fired).toMatchObject({ outcome: 'needs_ceo' })
  expect(fired?.spans).toContain('machine_fault')
  expect(refusalRows(w.db, 1)).toEqual([])
})

const GH = 'Command failed: gh pr list --repo acme/widget --state open --limit 100 --json number\nHTTP 502: Bad Gateway'

test('1822 D1 a kernel step gh throw is a blip', () => {
  const out = thrown(at(6), GH)
  expect(out).toMatchObject({ outcome: 'refuse', blip: true })
  expect(out.spans[0]).toMatch(/^threw: Command failed: gh pr list/)
  expect(out.note.endsWith(HELD)).toBe(true)
})

test('1822 D4 a seat gh throw and ENOBUFS are unchanged', () => {
  const seat = thrown(at(2), GH)
  expect(seat).toMatchObject({ outcome: 'refuse', to: 2 })
  expect(seat.blip).toBeUndefined()
  expect(thrown(at(6), 'spawnSync gh ENOBUFS')).toMatchObject({ outcome: 'needs_ceo', spans: ['machine_fault', 'threw: spawnSync gh ENOBUFS'] })
})

test('other throws still refuse', () => {
  expect(thrown(at(2), 'plan 123 has no checkout at /x/src')).toMatchObject({ outcome: 'refuse', spans: ['threw: plan 123 has no checkout at /x/src'] })
})

test.each([
  'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
  'Post "https://api.github.com/graphql": unexpected EOF',
  'dial tcp 140.82.112.6:443: i/o timeout',
  "fatal: unable to access 'https://github.com/x/y.git/': SSL connection timeout",
  'gh: Client Closed Request (HTTP 499)',
  'error: RPC failed; curl 92 HTTP/2 stream 5 was not closed cleanly: CANCEL (err 8)',
])('1532 D1 network throw %# holds as offline', (message) => {
  expect(thrown(at(6), message)).toMatchObject({ outcome: 'pass', held: true, spans: ['offline'] })
})

test('1532 D2 a 404 throw still refuses', () => {
  expect(thrown(at(2), 'gh: Not Found (HTTP 404)')).toMatchObject({ outcome: 'refuse', spans: ['threw: gh: Not Found (HTTP 404)'] })
})

const DOWN = `step 0 brief: the network is down; ${HELD}`

function heldFor(minutes: number, message = DOWN, on = false): { w: ReturnType<typeof world>; hold: number } {
  const w = world()
  approve(w.db, w.target)
  enable(w.db, 1, on)
  const at = new Date(Date.now() - minutes * 60_000).toISOString().replace('T', ' ').slice(0, 19)
  return { w, hold: logged(w.db, { plan: 1, kind: 'brief', actor: 'tick', outcome: 'pass', message, pointer: null, run: null }, at) }
}

const offlineHold = (w: ReturnType<typeof world>): unknown[] => drift(w.db, REGISTRY.filter((e) => e.name === 'offline_hold'), new Date())

test('a stale offline hold in a closed lane gets one event', async () => {
  const { w } = heldFor(180)
  expect(offlineHold(w)).toMatchObject([{ state: 'seen' }])
  await tick(w.db, w.root, stub(CARRIED))
  const [event] = eventsOf(w.db, 1, 'offline')
  expect(event?.message).toMatch(/^step 0 \w+: held offline at .+; not stepped since: its lane is not open$/)
  expect(offlineHold(w)).toEqual([])
})

test('a second tick adds no second offline event', async () => {
  const { w } = heldFor(180)
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED))
  expect(eventsOf(w.db, 1, 'offline')).toHaveLength(1)
})

test.each([
  [30, DOWN],
  [180, `step 0 brief: the store is locked; ${HELD}`],
  [180, `step 6 ready threw: Command failed: gh pr list; ${HELD}`],
])('a hold %i min old saying %s gets no offline event', async (minutes, message) => {
  const { w } = heldFor(minutes, message)
  await tick(w.db, w.root, stub(CARRIED))
  expect(eventsOf(w.db, 1, 'offline')).toEqual([])
})

test('a plan that ended after its hold is named by its state', async () => {
  const { w } = heldFor(180)
  end(w.db, 1, 'refused')
  await tick(w.db, w.root, stub(CARRIED))
  expect(eventsOf(w.db, 1, 'offline').map((e) => e.message)).toEqual([expect.stringMatching(/; not stepped since: it is refused$/)])
})

test('a held plan whose route fires is stepped, not noted', async () => {
  const { w, hold } = heldFor(180, DOWN, true)
  await tick(w.db, w.root, stub(CARRIED))
  expect(eventsOf(w.db, 1, 'offline')).toEqual([])
  expect(eventsAfter(w.db, hold).map((e) => e.kind)).toContain(at(0).name)
})

test('2062 D1 cut points the proxies at a dead port', () => {
  const env: NodeJS.ProcessEnv = { GH_TOKEN: 'x' }
  cut(env)
  expect(env).toEqual({ HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' })
})

test('2062 D2 a live run keeps the network', () => {
  const env: NodeJS.ProcessEnv = { CF_BENCH_LIVE: '1', GH_TOKEN: 'x' }
  cut(env)
  expect(env).toEqual({ CF_BENCH_LIVE: '1', GH_TOKEN: 'x' })
  const before: unknown = Reflect.get(Socket.prototype, 'connect')
  guard(env)
  expect(Reflect.get(Socket.prototype, 'connect')).toBe(before)
})

test('2062 D3 a socket to github.com throws the test name', () => {
  const line = `${String(expect.getState().currentTestName)} opened a socket to github.com:443`
  expect(() => connect(443, 'github.com')).toThrow(line)
  expect(() => tlsConnect(443, 'github.com')).toThrow(line)
  expect(reached.splice(0)).toEqual([line, line])
})

test('2062 D4 a caught fetch still fails the sweep', async () => {
  await expect(fetch('https://github.com')).rejects.toThrow()
  expect(swept).toThrow(`${String(expect.getState().currentTestName)} opened a socket to github.com:443`)
})

test('2062 D5 a socket to 127.0.0.1 opens', async () => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const socket = connect((server.address() as AddressInfo).port, '127.0.0.1')
  await once(socket, 'connect')
  socket.destroy()
  server.close()
  expect(reached).toEqual([])
})
