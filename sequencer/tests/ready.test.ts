import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { built as builtRow, newest } from '../../store/deliverables.ts'
import { addSetting } from '../../store/drift.ts'
import { eventsOf } from '../../store/events.ts'
import { rewind } from '../../store/plans.ts'
import { refusalsOf } from '../../store/refusals.ts'
import { record, since } from '../../store/signals.ts'
import { setEvidence } from '../../store/targets.ts'
import { verdictRows } from '../../store/verdict.ts'
import { tick } from '../index.ts'
import type { Fired } from '../kind.ts'
import { GRADES, headOf, type Wire } from '../push.ts'
import { cycle } from '../cycle.ts'
import { ASKED, CREDITS, proved, readyGate, SKIPPED } from '../ready.ts'
import { mapOf } from '../steps.ts'
import { SILENT, waive, WAIVED } from '../waived.ts'
import { cloned, get, git, headSha, maybe, put, srcDir } from '../workspace.ts'
import { TEMPLATED } from './bases.ts'
import { approve, built, CARRIED, plan, scored, stub, TYPESCRIPT, watched, world, type World } from './world.ts'

const atReady = async (log: string[], over: Partial<Wire> = {}, handback = (): string => CARRIED,
  files = TYPESCRIPT): Promise<[World, () => Promise<Fired | undefined>]> => {
  const w = world('warm', undefined, files)
  approve(w.db, w.target)
  const wire = { ...watched(log, w.root, 1), ...over }
  const lap = async (): Promise<Fired | undefined> => (await tick(w.db, w.root, stub(handback()), undefined, undefined, wire))[0]
  for (let at = 0; at < 6; at += 1) await lap()
  expect(plan(w.db, 1).step).toBe(6)
  return [w, lap]
}

const readyVerdicts = (w: World): number => verdictRows(w.db, 1).filter((v) => v.rail_id === 'ready').length

const UNPROVEN = { step: 6, name: 'ready', outcome: 'pass', spans: ['ready.unproven'] }

test('D1 D4 a built row after senior goes back to the rails', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log)
  const row = newest(w.db, 1)
  if (row === null) throw new Error('senior wrote no row')
  builtRow(w.db, { plan: 1, step: 2, seat: row.seat, diff_digest: row.diff_digest, evidence: row.evidence })
  const sent = log.length
  expect(await lap()).toMatchObject(UNPROVEN)
  expect(plan(w.db, 1)).toMatchObject({ step: 3, retries: 0 })
  expect(readyVerdicts(w)).toBe(0)
  expect(refusalsOf(w.db, 1)).toBe(0)
  expect(log.slice(sent).filter((l) => l.startsWith('send '))).toEqual([])
})

test('D2 an outside plan with no checkout is refused, not cloned', async () => {
  const [w, lap] = await atReady([])
  rmSync(srcDir(w.root, 1), { recursive: true, force: true })
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['checkout'] })
  expect(cloned(srcDir(w.root, 1))).toBe(false)
})

test('D4 an unsigned commit on a signed target is refused', async () => {
  const [w, lap] = await atReady([])
  built(w.root, 1, 'export const bye = (): string => "bye"')
  for (let at = 2; at < 6; at += 1) await lap()
  expect(plan(w.db, 1).step).toBe(6)
  mkdirSync(join(w.root, 'profiles/acme'), { recursive: true })
  writeFileSync(join(w.root, 'profiles/acme/widget.yml'), 'signed: true\n')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['ready.unsigned'] })
  expect(readyVerdicts(w)).toBe(0)
})

test('D2 the senior write needs no checkout', async () => {
  const [w] = await atReady([])
  const write = proved(w.db, w.root, plan(w.db, 1), mapOf('pr_path').at(5))
  const row = newest(w.db, 1)
  if (row === null) throw new Error('senior wrote no row')
  builtRow(w.db, { plan: 1, step: 2, seat: row.seat, diff_digest: row.diff_digest, evidence: row.evidence })
  rmSync(srcDir(w.root, 1), { recursive: true, force: true })
  write()
  expect(newest(w.db, 1)?.state).toBe('gated')
})

test('D2 D3 bytes changed after senior are proved again', async () => {
  const [w, lap] = await atReady([])
  built(w.root, 1, 'export const bye = (): string => "bye"')
  expect(await lap()).toMatchObject(UNPROVEN)
  expect(plan(w.db, 1)).toMatchObject({ step: 3, retries: 0 })
  expect(readyVerdicts(w)).toBe(0)
  for (let at = 3; at < 6; at += 1) await lap()
  expect(plan(w.db, 1).step).toBe(6)
  await lap()
  expect(readyVerdicts(w)).toBe(1)
})

test('a cycle runs from the 21st to the next 21st', () => {
  const iso = (c: { start: Date; reset: Date }): string[] => [c.start.toISOString(), c.reset.toISOString()]
  expect(iso(cycle(new Date('2026-11-21T12:00:00.000Z')))).toEqual(['2026-11-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z'])
  expect(iso(cycle(new Date('2026-12-31T00:00:00.000Z')))).toEqual(['2026-12-21T00:00:00.000Z', '2027-01-21T00:00:00.000Z'])
})

const SPENT = (): string => `Greptile out of credits until ${cycle(new Date()).reset.toISOString().slice(0, 10)}`

test('a spent cycle passes with the reset date, Greptile unasked', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, { rehearse: () => undefined })
  put(w.root, 2, ASKED, `${'f'.repeat(40)} ${new Date().toISOString()}\n`.repeat(CREDITS))
  expect(await lap()).toMatchObject({ step: 6, name: 'ready', outcome: 'pass',
    note: expect.stringContaining(`; no Greptile score: ${SPENT()}`) as unknown })
  expect(log.filter((l) => l.startsWith('review '))).toEqual([])
  expect(plan(w.db, 1).step).toBe(7)
  expect(get(w.root, 1, SKIPPED)).toBe(`${headSha(srcDir(w.root, 1))} ${SPENT()}\n`)
  expect(eventsOf(w.db, 1, SKIPPED)).toEqual([{ actor: 'ready', outcome: 'pass', message: 'caliperforge/widget' }])
})

const fixes = (w: World): void => {
  mkdirSync(join(w.root, 'profiles/acme'), { recursive: true })
  writeFileSync(join(w.root, 'profiles/acme/widget.yml'), 'issue_ref: Fixes\n')
}

test('an empty template heading in pr.md is refused at ready', async () => {
  const [w, lap] = await atReady([], {}, undefined, TEMPLATED)
  fixes(w)
  put(w.root, 1, 'pr.md', '## Linked issue\n\nFixes #12.\n\n## Testing\n\n<!-- commands run -->\n')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['body:5 ready.template_empty'] })
  put(w.root, 1, 'pr.md', '## Linked issue\n\nFixes #12.\n\n## Testing\n\n`npm test`\n')
  for (let at = 0; plan(w.db, 1).step !== 6 && at < 4; at += 1) await lap()
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass' })
  expect(plan(w.db, 1).step).toBe(7)
})

test('the plan profile alone requires the closing line', async () => {
  const [w, lap] = await atReady([], {}, undefined, TEMPLATED)
  put(w.root, 1, 'profile.yml', 'issue_ref: Fixes\n')
  put(w.root, 1, 'pr.md', '## Linked issue\n\nAddresses #12.\n\n## Testing\n\n`npm test`\n')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['body:1 ready.closing'] })
})

test('an open PR is judged only on the pr.md step 8 posts', async () => {
  const [w, lap] = await atReady([], {}, undefined, TEMPLATED)
  fixes(w)
  setEvidence(w.db, w.target, 'https://github.com/acme/widget/pull/7')
  const brief = get(w.root, 1, 'issue.md')
  rmSync(join(w.root, '.cf/work/1/issue.md'))
  expect(readyGate(w.db, w.root, plan(w.db, 1), watched([], w.root, 1))).toMatchObject({ outcome: 'pass', spans: [] })
  put(w.root, 1, 'issue.md', brief)
  put(w.root, 1, 'pr.md', '## Linked issue\n\nFixes #12.\n\n## Testing\n\n<!-- commands run -->\n')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['body:5 ready.template_empty'] })
})

test('an open-PR round answering R7 with no summary is refused', async () => {
  const [w] = await atReady([])
  const gate = (): unknown => readyGate(w.db, w.root, plan(w.db, 1), watched([], w.root, 1))
  const answered = (summary: string): void => {
    put(w.root, 1, 'step-2.handback.md', `built\n\n---\n${summary}done:\n  - id: R7\n    status: done\n    pointer: src/hello.ts:1\n---\n`)
  }
  answered('')
  expect(gate()).not.toMatchObject({ spans: ['ready.summary'] })
  setEvidence(w.db, w.target, 'https://github.com/acme/widget/pull/7')
  expect(gate()).toEqual({ outcome: 'refuse', spans: ['ready.summary'], to: 2, note: 'step-2.handback.md answers R7 with no summary: line' })
  answered('summary: Hello takes a name\n')
  expect(gate()).not.toMatchObject({ spans: ['ready.summary'] })
  put(w.root, 1, 'step-2.handback.md', CARRIED)
  expect(gate()).not.toMatchObject({ spans: ['ready.summary'] })
})

test('a repo with no template is not held to one', async () => {
  const [w, lap] = await atReady([])
  fixes(w)
  put(w.root, 1, 'pr.md', '## Testing\n\n<!-- commands run -->\n\nAddresses #12.\n')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: [] })
})

const UNSCORED = { rehearse: (): void => undefined }

const reviews = (log: string[]): string[] => log.filter((l) => l.startsWith('review '))

/** Greptile's `score` at the head, with one finding listed under `badge`. */
const finding = (w: World, score: number, badge: string): void => {
  scored(w.root, 1, score, `Confidence Score: ${String(score)}/5`)
  put(w.root, 1, `findings-${headOf(w.root, 1).sha}.md`, `- G11 <img alt="${badge}" src="https://greptile.com/p.svg"> the empty name is never refused\n`)
}

test('a second head at ready gets its own ask', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, UNSCORED)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'] })
  const first = headSha(srcDir(w.root, 1))
  built(w.root, 1, 'export const two = 2')
  for (let at = 0; at < 4; at += 1) await lap()
  expect(plan(w.db, 1).step).toBe(6)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'] })
  expect(reviews(log)).toHaveLength(2)
  const second = headSha(srcDir(w.root, 1))
  expect(second).not.toBe(first)
  expect(get(w.root, 1, ASKED).trim().split('\n').map((l) => l.split(' ')[0])).toEqual([first, second])
})

test('one unscored head at ready is asked once', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, UNSCORED)
  await lap()
  await lap()
  expect(plan(w.db, 1).step).toBe(6)
  expect(reviews(log)).toHaveLength(1)
  expect(get(w.root, 1, ASKED).trim().split('\n')).toHaveLength(1)
})

test('D2 a P2-only head stays at step 6', async () => {
  const [w, lap] = await atReady([], UNSCORED)
  finding(w, 4, 'P2')
  const fired = await lap()
  expect(fired).toMatchObject({ step: 6, outcome: 'refuse', spans: ['greptile:4/5'] })
  expect(fired?.note).toMatch(/P2s are fixed in one batch before sign-off; Greptile is not asked again$/)
  expect(plan(w.db, 1).step).toBe(6)
  await lap()
  expect(plan(w.db, 1).step).toBe(6)
})

test('D3 an open P1 goes to the builder once', async () => {
  const log: string[] = []
  let handback = CARRIED
  const [w, lap] = await atReady(log, UNSCORED, () => handback)
  await lap()
  finding(w, 4, 'P1')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['greptile:4/5'] })
  expect(plan(w.db, 1).step).toBe(2)
  handback = CARRIED.replace(/---\n$/, '  - id: G11\n    status: done\n    pointer: src/hello.ts:2\n---\n')
  built(w.root, 1, 'export const two = 2')
  for (let at = 0; plan(w.db, 1).step !== 6 && at < 8; at += 1) await lap()
  await lap()
  scored(w.root, 1, 5)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass' })
  expect(plan(w.db, 1).step).toBe(7)
  expect(reviews(log)).toHaveLength(2)
})

test('an earlier finding with no fix or reply goes back', async () => {
  const log: string[] = []
  let handback = CARRIED
  const [w, lap] = await atReady(log, UNSCORED, () => handback)
  await lap()
  finding(w, 4, 'P1')
  await lap()
  handback = CARRIED.replace(/---\n$/, '  - id: G11\n    status: done\n    pointer: src/untouched.ts:1\n---\n')
  built(w.root, 1, 'export const two = 2')
  for (let at = 0; plan(w.db, 1).step !== 6 && at < 8; at += 1) await lap()
  await lap()
  scored(w.root, 1, 5)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['greptile.unhandled'] })
  expect(reviews(log)).toHaveLength(2)
  expect(plan(w.db, 1).step).toBe(2)
  expect(get(w.root, 1, 'refusal.md')).toContain('- G11 ')
  put(w.root, 1, 'rulings.md', 'G11 overruled: src/hello.ts:1 refuses it\n')
  expect(readyGate(w.db, w.root, plan(w.db, 1), { ...watched([], w.root, 1), ...UNSCORED })).toMatchObject({ outcome: 'pass' })
})

test('a fix two rebuilds back still answers its finding', async () => {
  const log: string[] = []
  let handback = CARRIED
  const [w, lap] = await atReady(log, UNSCORED, () => handback)
  await lap()
  finding(w, 4, 'P1')
  await lap()
  handback = CARRIED.replace(/---\n$/, '  - id: G11\n    status: done\n    pointer: src/hello.ts:2\n---\n')
  for (const line of ['export const two = 2', 'export const three = 3']) {
    rewind(w.db, 1, 2)
    built(w.root, 1, line)
    for (let at = 0; plan(w.db, 1).step < 4 && at < 8; at += 1) await lap()
    handback = CARRIED
  }
  rewind(w.db, 1, 2)
  built(w.root, 1, 'export const four = 4')
  for (let at = 0; plan(w.db, 1).step !== 6 && at < 8; at += 1) await lap()
  expect(get(w.root, 1, 'step-2.handback.prev.md')).not.toContain('G11')
  await lap()
  scored(w.root, 1, 5)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass' })
  expect(reviews(log)).toHaveLength(2)
}, 120_000)

test('a waiver at another head holds on greptile.missing', async () => {
  const [w, lap] = await atReady([], UNSCORED)
  put(w.root, 1, WAIVED, `${'f'.repeat(40)} coo fork silent\n`)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'] })
  expect(plan(w.db, 1).step).toBe(6)
})

test('a waiver at the head passes to step 7, Greptile unasked', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, UNSCORED)
  const sha = waive(w.db, w.root, 1, 'coo', 'fork silent')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: [],
    note: expect.stringContaining(`; Greptile waived at ${sha.slice(0, 12)} by coo: fork silent`) as unknown })
  expect(plan(w.db, 1).step).toBe(7)
  expect(reviews(log)).toEqual([])
})

const ago = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString()

test('a fork silent past 14 days passes after its window', async () => {
  const log: string[] = []
  const last = ago(SILENT + 1)
  const silent = { ...UNSCORED, heard: (): string => last }
  const [w, lap] = await atReady(log, silent)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'],
    note: expect.stringContaining('has no Greptile score yet, tick 1 of 45') as unknown })
  expect(eventsOf(w.db, 1, 'greptile.silent')).toEqual([])
  put(w.root, 1, GRADES, `${headSha(srcDir(w.root, 1))} 45`)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: [],
    note: expect.stringContaining(`; no Greptile score: Greptile silent on caliperforge/widget since ${last.slice(0, 10)}`) as unknown })
  expect(plan(w.db, 1).step).toBe(7)
  expect(reviews(log)).toHaveLength(1)
  expect(maybe(w.root, 1, ASKED)).toMatch(new RegExp(`^${headSha(srcDir(w.root, 1))} `))
  expect(readyGate(w.db, w.root, plan(w.db, 1), { ...watched([], w.root, 1), ...silent })).toMatchObject({ outcome: 'pass' })
  expect(eventsOf(w.db, 1, 'greptile.silent')).toEqual([{ actor: 'ready', outcome: 'pass', message: 'caliperforge/widget' }])
})

test('an unselected fork refuses ready and asks nothing', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, { ...UNSCORED, greptile: () => 'unselected' })
  expect(await lap()).toMatchObject({ step: 6, outcome: 'refuse', spans: ['greptile.installed'],
    note: 'caliperforge/widget is not selected in Greptile\'s installation on caliperforge' })
  expect(reviews(log)).toEqual([])
  expect(maybe(w.root, 1, ASKED)).toBeNull()
})

test('an unlisted silent fork holds on greptile.missing', async () => {
  const [w, lap] = await atReady([], { ...UNSCORED, heard: () => ago(SILENT + 1), greptile: () => 'unlisted' })
  const fired = await lap()
  expect(fired).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'] })
  expect(fired?.note).not.toContain('HTTP 403')
  expect(eventsOf(w.db, 1, 'greptile.silent')).toEqual([])
})

test('a score arriving during the wait on a silent fork is judged', async () => {
  const [w, lap] = await atReady([], { ...UNSCORED, heard: () => ago(SILENT + 1) })
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'] })
  scored(w.root, 1, 5)
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: [] })
  expect(plan(w.db, 1).step).toBe(7)
  expect(eventsOf(w.db, 1, 'greptile.silent')).toEqual([])
})

test('a spent cycle on a silent fork passes, Greptile unasked', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, { ...UNSCORED, heard: () => ago(SILENT + 1) })
  put(w.root, 2, ASKED, `${'f'.repeat(40)} ${new Date().toISOString()}\n`.repeat(CREDITS))
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', note: expect.stringContaining(`; no Greptile score: ${SPENT()}`) as unknown })
  expect(reviews(log)).toEqual([])
  expect(plan(w.db, 1).step).toBe(7)
})

test('a fork heard within 14 days is asked and holds', async () => {
  const log: string[] = []
  const [w, lap] = await atReady(log, { ...UNSCORED, heard: () => ago(SILENT - 1) })
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: ['greptile.missing'] })
  expect(reviews(log)).toHaveLength(1)
  expect(eventsOf(w.db, 1, 'greptile.silent')).toEqual([])
})

const SCRIPT = "require('fs').appendFileSync(process.env.MARK, 'ran\\n'); process.exit(Number(process.env.EXIT))"

/** Maps `src/hello.ts` to a `node -e` run that marks a file under the world root, and turns the switch on unless `on` is false. */
const mapped = (w: World, env: Record<string, string>, host: string[] = [], on = true): string => {
  const mark = join(w.root, 'live.ran')
  mkdirSync(join(w.root, 'profiles/acme'), { recursive: true })
  writeFileSync(join(w.root, 'profiles/acme/widget.yml'),
    JSON.stringify({ live_tests: { 'src/hello.ts': { run: ['node', '-e', SCRIPT], env: { MARK: mark, ...env }, host } } }))
  if (on) addSetting(w.db, { key: 'ready.live_tests', value: '1', who: 'ceo', origin_kind: 'ruling', origin_ref: 'test', set_at: new Date().toISOString() })
  return mark
}

/** At ready with `src/hello.ts` in the diff. */
const edited = async (): Promise<[World, () => Promise<Fired | undefined>]> => {
  const [w, lap] = await atReady([])
  built(w.root, 1, 'export const bye = (): string => "bye"')
  for (let at = 2; at < 6; at += 1) await lap()
  expect(plan(w.db, 1).step).toBe(6)
  return [w, lap]
}

test('a mapped live test runs once at the head and passes', async () => {
  const [w, lap] = await edited()
  const mark = mapped(w, { EXIT: '0' })
  const sha = headSha(srcDir(w.root, 1))
  const passed = { outcome: 'pass', note: expect.stringContaining(`; live src/hello.ts passed at ${sha.slice(0, 12)}`) as unknown }
  expect(await lap()).toMatchObject({ step: 6, ...passed })
  expect(plan(w.db, 1).step).toBe(7)
  expect(readyGate(w.db, w.root, plan(w.db, 1), watched([], w.root, 1))).toMatchObject(passed)
  expect(readFileSync(mark, 'utf8')).toBe('ran\n')
  const log = join(w.root, `.cf/work/1/live-${sha.slice(0, 12)}-0.log`)
  expect(JSON.parse(get(w.root, 1, 'live.json'))).toEqual({ sha, runs: [{ test: 'src/hello.ts', ok: true, command: `node -e ${SCRIPT}`, log }] })
  expect(existsSync(log)).toBe(true)
  expect(eventsOf(w.db, 1, 'live_test')).toEqual([{ actor: 'ready', outcome: 'pass', message: `node -e ${SCRIPT}` }])
})

test('a failing live test goes back to the builder', async () => {
  const [w, lap] = await edited()
  mapped(w, { EXIT: '3' })
  const fired = await lap()
  expect(fired).toMatchObject({ step: 6, outcome: 'refuse', spans: ['live_test'] })
  expect(fired?.note).toContain(`live test \`node -e ${SCRIPT}\` failed`)
  expect(fired?.note).toContain('/.cf/work/1/live-')
  expect(plan(w.db, 1).step).toBe(2)
})

test('a missing host value or ~/ file is needs_coo, nothing run', async () => {
  const [w] = await edited()
  vi.stubEnv('CF_ENV_FILE', join(w.root, 'no-env'))
  vi.stubEnv('CF_LIVE_TEST_KEY', '')
  const mark = mapped(w, { EXIT: '0' }, ['CF_LIVE_TEST_KEY'])
  const gate = (): unknown => readyGate(w.db, w.root, plan(w.db, 1), watched([], w.root, 1))
  expect(gate()).toEqual({ outcome: 'needs_coo', spans: ['live_test.credential'], note: 'host variable CF_LIVE_TEST_KEY has no value; no live test ran' })
  mapped(w, { EXIT: '0', CREDS: '~/.config/caliperforge/cf-live-test-absent.json' }, [], false)
  expect(gate()).toMatchObject({ outcome: 'needs_coo', spans: ['live_test.credential'], note: expect.stringContaining('CREDS names ') as unknown })
  vi.unstubAllEnvs()
  expect(existsSync(mark)).toBe(false)
  expect(maybe(w.root, 1, 'live.json')).toBeNull()
  expect(eventsOf(w.db, 1, 'live_test')).toEqual([])
})

test('an unmapped diff or a switch off runs nothing', async () => {
  const [w, lap] = await edited()
  const mark = mapped(w, { EXIT: '3' }, [], false)
  expect(readyGate(w.db, w.root, plan(w.db, 1), watched([], w.root, 1))).toMatchObject({ outcome: 'pass', spans: [] })
  writeFileSync(join(w.root, 'profiles/acme/widget.yml'), JSON.stringify({ live_tests: { 'src/other.ts': { run: ['node', '-e', SCRIPT] } } }))
  addSetting(w.db, { key: 'ready.live_tests', value: '1', who: 'ceo', origin_kind: 'ruling', origin_ref: 'test', set_at: new Date().toISOString() })
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: [] })
  expect(plan(w.db, 1).step).toBe(7)
  expect(existsSync(mark)).toBe(false)
  expect(maybe(w.root, 1, 'live.json')).toBeNull()
})

const atGate = (w: World): unknown => readyGate(w.db, w.root, plan(w.db, 1), watched([], w.root, 1))

const unanswered = (ids: string): unknown => ({ outcome: 'needs_coo', spans: ['ready.unanswered'],
  note: expect.stringMatching(new RegExp(`^unanswered at [0-9a-f]{12}: ${ids}$`)) as unknown })

const handback = (w: World, answers: string, rows: string): void =>
  void put(w.root, 1, 'step-2.handback.md', CARRIED.replace('- F1 fixed: hello takes a name\n', `$&${answers}`).replace(/---\n$/, `${rows}---\n`))

const blind = (w: World, rows: string): void => {
  const { dir, sha } = headOf(w.root, 1)
  put(w.root, 1, `findings-${git(dir, ['rev-parse', `${sha}^{tree}`]).trim()}.md`, rows)
}

test('a disputed blind B P2 is needs_coo, no ready verdict', async () => {
  const [w] = await edited()
  blind(w, '- B1 P2 src/hello.ts:1 the name is lost\n')
  handback(w, '- B1 disputed: the name is kept\n', '')
  expect(atGate(w)).toEqual(unanswered('B1'))
  expect(readyVerdicts(w)).toBe(0)
})

test('an unruled blind B P3 is needs_coo until overruled', async () => {
  const [w] = await edited()
  blind(w, '- B2 P3 src/hello.ts:2 a nit\n')
  expect(atGate(w)).toEqual(unanswered('B2'))
  put(w.root, 1, 'rulings.md', 'B2 overruled: the maintainer does not hold to it\n')
  expect(atGate(w)).toMatchObject({ outcome: 'pass', spans: [] })
})

test('an inline comment needs a done pointer inside the diff', async () => {
  const [w] = await edited()
  put(w.root, 1, 'ask.md', `${get(w.root, 1, 'ask.md')}\ninline:\n- r11 maintainer src/hello.ts:3 rename\n`)
  expect(atGate(w)).toEqual(unanswered('r11'))
  handback(w, '', '  - id: r11\n    status: done\n    pointer: src/untouched.ts:1\n')
  expect(atGate(w)).toEqual(unanswered('r11'))
  handback(w, '', '  - id: r11\n    status: done\n    pointer: src/hello.ts:1\n')
  expect(atGate(w)).toMatchObject({ outcome: 'pass', spans: [] })
})

test('a B fixed: line outside the diff is needs_coo', async () => {
  const [w] = await edited()
  blind(w, '- B1 P2 src/hello.ts:1 the name is lost\n')
  handback(w, '- B1 fixed: src/untouched.ts:1 the name is kept\n', '')
  expect(atGate(w)).toEqual(unanswered('B1'))
  handback(w, '- B1 fixed: `src/hello.ts:1` the name is kept\n', '')
  expect(atGate(w)).toMatchObject({ outcome: 'pass', spans: [] })
})

test('a reviewer ask marked cannot-be-done is needs_coo', async () => {
  const [w] = await edited()
  record(w.db, { repo: 'acme/widget', pr: 7, kind: 'review', author: 'maintainer', at: new Date().toISOString(),
    external_id: 'r1', score: null, plan: 1, body: 'Name it greet.', state: 'CHANGES_REQUESTED' })
  const id = `R${String(since(w.db, 1).find((s) => s.kind === 'review')?.id)}`
  handback(w, '', `  - id: ${id}\n    status: cannot-be-done\n    pointer: src/hello.ts:1\n`)
  expect(atGate(w)).toEqual(unanswered(id))
})

test('a waiver at the head passes on a spent month', async () => {
  const [w, lap] = await atReady([], UNSCORED)
  put(w.root, 2, ASKED, `${'f'.repeat(40)} ${new Date().toISOString()}\n`.repeat(CREDITS))
  waive(w.db, w.root, 1, 'ceo', 'fork silent')
  expect(await lap()).toMatchObject({ step: 6, outcome: 'pass', spans: [] })
  expect(plan(w.db, 1).step).toBe(7)
})
