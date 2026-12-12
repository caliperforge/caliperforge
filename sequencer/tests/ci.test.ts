import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Gh } from '../../rails/ci-green/index.ts'
import { addSetting } from '../../store/drift.ts'
import { ofKind, pointers } from '../../store/events.ts'
import { width } from '../../store/lanes.ts'
import { current } from '../../store/now.ts'
import { dropPlan, rewind } from '../../store/plans.ts'
import { readingsSince } from '../../store/readings.ts'
import { passed } from '../../store/ready.ts'
import { tick } from '../index.ts'
import { ciChecks, SHOWS } from '../ci.ts'
import { picks } from '../next.ts'
import type { Wire } from '../push.ts'
import { maybe, put, srcDir } from '../workspace.ts'
import { CARRIED, internalPlan, ours, plan, RUN, runsAfter, runsOn, stub, tip, watched, world, type World } from './world.ts'

const ID = 2

/** The fixture checkout has no package.json, so its laptop checks run nothing. */
const LOCAL = 'pre-review: six rails pass; checks ran none'

const ESC = String.fromCharCode(27)

const LOG = [
  `check\tRun npm run test\t2026-09-26T13:10:02.1234567Z ${ESC}[31m FAIL ${ESC}[39m src/hello.test.ts > hello > says hey`,
  'check\tRun npm run test\t2026-09-26T13:10:02.1534567Z ^[[41m^[[1m FAIL ^[[22m^[[49m src/bye.test.ts^[[2m > ^[[22mbye > says bye',
  'check\tRun npm run test\t2026-09-26T13:10:02.2234567Z AssertionError: expected "hi" to be "hey"',
  'check\tRun npm run test\t2026-09-26T13:10:03.0000000Z ##[error]Process completed with exit code 1.',
].join('\n')

function mine(where: string | null = 'ci'): World {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, ID)
  if (where !== null) {
    addSetting(w.db, { key: 'checks.where', value: where, who: 'ceo', origin_kind: 'ruling', origin_ref: 'ceo-2026-09-26', set_at: '2026-09-26' })
  }
  return w
}

async function toRails(w: World, wire: Wire): Promise<void> {
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
}

async function rails(w: World, wire: Wire): Promise<{ step: number; outcome: string; note: string; spans: string[] } | undefined> {
  return (await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire))[0]
}

test('green at the head passes step 3 without the laptop suite', async () => {
  const w = mine()
  const sent: string[] = []
  const wire = watched(sent, w.root, ID)
  await toRails(w, wire)
  const fired = await rails(w, wire)
  expect(fired).toMatchObject({ step: 3, outcome: 'pass' })
  expect(fired?.note).toContain('checks ran on GitHub CI at caliperforge/caliperforge@')
  expect(sent).toEqual(['send src +p2-let-an-internal-plan-run'])
  expect(passed(w.db, ID, 'rail_id', 'checks')).toBe(true)
  expect(plan(w.db, ID).step).toBe(4)
})

test('a pass on GitHub CI leaves out no rewritten file', async () => {
  const w = mine()
  const wire = watched([], w.root, ID)
  await toRails(w, wire)
  put(w.root, ID, 'step-3.rewritten', 'src/hello.ts')
  expect(await rails(w, wire)).toMatchObject({ step: 3, outcome: 'pass' })
  expect(maybe(w.root, ID, 'step-3.rewritten')).toBeNull()
})

test('no run yet holds step 3, then the run passes it', async () => {
  const w = mine()
  const wire = watched([], w.root, ID, runsAfter(w.root, ID, 1))
  await toRails(w, wire)
  expect(await rails(w, wire)).toMatchObject({ step: 3, outcome: 'pass' })
  expect(plan(w.db, ID).step).toBe(3)
  expect(current(w.db).find((n) => n.plan === ID)).toMatchObject({ doing: 'waiting on CI' })
  expect((await rails(w, wire))?.note).toContain('GitHub CI')
  expect(plan(w.db, ID).step).toBe(4)
})

test('red sends the build back naming the failing test', async () => {
  const w = mine()
  const listed = runsOn(w.root, ID, 'completed', 'failure')
  const gh: Gh = (args) => (args.includes('--log-failed') ? LOG : listed(args))
  const wire = watched([], w.root, ID, gh)
  await toRails(w, wire)
  const fired = await rails(w, wire)
  expect(fired).toMatchObject({ step: 3, outcome: 'refuse' })
  expect(fired?.spans).toEqual(['checks:test', 'src/hello.test.ts hello > says hey', 'src/bye.test.ts bye > says bye'])
  expect(fired?.note).toBe('npm run test on GitHub CI exit 1')
  expect(plan(w.db, ID).step).toBe(2)
})

test('no run past the window runs the suite on the laptop', async () => {
  const w = mine()
  const wire = watched([], w.root, ID, () => '[]')
  await toRails(w, wire)
  for (let at = 0; at < SHOWS; at += 1) await rails(w, wire)
  expect(plan(w.db, ID).step).toBe(3)
  expect((await rails(w, wire))?.note).toBe(LOCAL)
})

/** A run in progress for the first `reads` listings of the head, then green. */
function going(w: World, reads: number): Gh {
  const running = runsOn(w.root, ID, 'in_progress', '')
  const green = runsOn(w.root, ID)
  let read = 0
  return (args) => {
    if (args.includes('main')) return '[]'
    read += 1
    return read <= reads ? running(args) : green(args)
  }
}

/** One run at the head carrying the 23 minutes it took. */
function stamped(w: World, status: string): Gh {
  return () => JSON.stringify([{ headSha: tip(w.root, ID), status, conclusion: status === 'completed' ? 'success' : '', url: RUN,
    workflowName: 'CI', startedAt: '2026-12-03T10:00:00Z', updatedAt: '2026-12-03T10:23:00Z' }])
}

test('a finished CI run writes its seconds as a ci_github reading', async () => {
  const w = mine()
  const wire = watched([], w.root, ID, stamped(w, 'completed'))
  await toRails(w, wire)
  expect(await rails(w, wire)).toMatchObject({ step: 3, outcome: 'pass' })
  expect(readingsSince(w.db, 'ci_github', '')).toMatchObject([{ reading: 'ci_github', cause: 'CI', value: 1380, detail: RUN }])
  expect(readingsSince(w.db, 'suite_local', '')).toEqual([])
})

test('a run still going writes no ci_github reading', async () => {
  const w = mine()
  const wire = watched([], w.root, ID, stamped(w, 'in_progress'))
  await toRails(w, wire)
  expect(ciChecks(w.db, w.root, plan(w.db, ID), wire)).toHaveProperty('wait')
  expect(readingsSince(w.db, 'ci_github', '')).toEqual([])
})

test('2058 D1 a run going at tick 21 waits, then green passes', async () => {
  const w = mine()
  const wire = watched([], w.root, ID, going(w, 29))
  await toRails(w, wire)
  const seen = Array.from({ length: 30 }, () => ciChecks(w.db, w.root, plan(w.db, ID), wire))
  expect(seen[20]).toHaveProperty('wait')
  expect(seen[28]).toHaveProperty('wait')
  expect(seen[29]).toMatchObject({ failed: null })
})

test('a job waiting on its run gives its slot to the next', async () => {
  const w = mine()
  internalPlan(w.db, w.root, 3, 'let a second plan run', 35)
  width(w.db, 1, 1)
  const wire = watched([], w.root, ID, going(w, 2))
  await toRails(w, wire)
  await rails(w, wire)
  expect(plan(w.db, ID).step).toBe(3)
  const fired = await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(fired.find((f) => f.plan === 3)).toMatchObject({ step: 0 })
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(plan(w.db, ID).step).toBe(4)
  expect(current(w.db).some((n) => n.plan === ID)).toBe(false)
  expect(picks(w.db, { ...w.pipe, max_concurrent: 1 }).map((p) => p.id)).toEqual([ID])
})

test('2058 D2 a run still going at tick 61 falls back', async () => {
  const w = mine()
  const wire = watched([], w.root, ID, runsOn(w.root, ID, 'in_progress', ''))
  await toRails(w, wire)
  const seen = Array.from({ length: 61 }, () => ciChecks(w.db, w.root, plan(w.db, ID), wire))
  expect(seen.slice(0, 60).every((ci) => ci !== null && 'wait' in ci)).toBe(true)
  expect(seen[60]).toEqual({ fallback: true })
  expect((await rails(w, wire))?.note).toBe(LOCAL)
})

test('a push that fails runs the suite on the laptop', async () => {
  const w = mine()
  const wire: Wire = { ...watched([], w.root, ID), send: () => { throw new Error('offline') } }
  await toRails(w, wire)
  expect((await rails(w, wire))?.note).toBe(LOCAL)
  expect(ofKind(w.db, 'swallowed')).toMatchObject([{ plan: ID, actor: 'ciChecks', message: 'offline' }])
})

test('D5 a deleted branch is gone and never sent or listed again', async () => {
  const w = mine()
  const sent: string[] = []
  const wire = watched(sent, w.root, ID, (args) => { sent.push(args.slice(0, 2).join(' ')); throw new Error('HTTP 404: Not Found') })
  await toRails(w, wire)
  expect((await rails(w, wire))?.note).toBe(LOCAL)
  expect(pointers(w.db, 'gone')).toEqual(['caliperforge/caliperforge:p2-let-an-internal-plan-run'])
  rewind(w.db, ID, 3)
  expect((await rails(w, wire))?.note).toBe(LOCAL)
  expect(sent).toEqual(['send src +p2-let-an-internal-plan-run', 'run list'])
})

test('1854 D5 a python subproject diff stays on the laptop', async () => {
  const w = mine()
  const sent: string[] = []
  const wire = watched(sent, w.root, ID)
  await toRails(w, wire)
  const src = srcDir(w.root, ID)
  mkdirSync(join(src, 'tools', 'x'), { recursive: true })
  writeFileSync(join(src, 'tools', 'x', 'pyproject.toml'), '')
  writeFileSync(join(src, 'tools', 'x', 'a.py'), 'x = 1\n')
  expect(ciChecks(w.db, w.root, plan(w.db, ID), wire)).toBeNull()
  expect(sent).toEqual([])
})

test('no switch: the laptop runs the suite and nothing is sent', async () => {
  const w = mine(null)
  const sent: string[] = []
  const wire = watched(sent, w.root, ID)
  await toRails(w, wire)
  expect((await rails(w, wire))?.note).toBe(LOCAL)
  expect(sent).toEqual([])
})
