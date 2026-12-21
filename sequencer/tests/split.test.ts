import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Packet, Provider } from '../../providers/kind.ts'
import { shape, split, STANDING, unclear, wide, wideTicket } from '../brief.ts'
import { tick } from '../index.ts'
import { assembly, onto } from '../home.ts'
import { following, languages, parted, released } from '../split.ts'
import { built, MEASURE, UNBUILT, WHY } from '../reroute.ts'
import { upsertRule } from '../../store/index.ts'
import { refilled } from '../refill.ts'
import { unrelayed } from '../relayed.ts'
import { unran } from '../reproduced.ts'
import { languageFor } from '../route.ts'
import type { Wire } from '../push.ts'
import { checkout, git, maybe, planDir, put, SELF, srcDir } from '../workspace.ts'
import { PARENT } from '../parent.ts'
import { gates } from '../../store/approvals.ts'
import { pushedRow } from '../../store/deliverables.ts'
import { record } from '../../store/files.ts'
import { builder } from '../../templates/pr-path.ts'
import { refile } from '../../cli/refile.ts'
import { measure } from '../steps.ts'
import { logged, ofKind, pointers, runLogged, runRows } from '../../store/events.ts'
import { priority } from '../../store/lanes.ts'
import { setLimit } from '../../store/limits.ts'
import { addPart, allParts, queuePart } from '../../store/parts.ts'
import { allPlans, dropPlan, end, finish, putPlan } from '../../store/plans.ts'
import { afterOf, recordListing } from '../../store/tickets.ts'
import { TYPESCRIPT } from './bases.ts'
import { approve, CARRIED, internalPlan, ours, plan, stub, watched, world, type World } from './world.ts'

const ID = 2

const PARTS = ['---', 'outcome: split', 'parts:',
  '  - title: file the parts', '    what: the machine files each part', '    why: one job per ticket', '    ends: two issues exist',
  '  - title: queue them in order', '    what: a landing queues the next', '    why: order without a gate', '    ends: the last closes the parent',
  '---', ''].join('\n')

const AFTER = (after: (string | null)[]): string => ['---', 'outcome: split', 'parts:',
  ...after.flatMap((a, i) => [`  - title: part ${String(i)}`, '    what: w', '    why: y', '    ends: e', ...a === null ? [] : [`    after: ${a}`]]),
  '---', ''].join('\n')

const BRIEF_OF = (paths: string[]): string => `# t\n\n## Files\n\n${paths.map((p) => `- ${p}`).join('\n')}\n`

function mine(): World {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, ID)
  return w
}

function partPlan(w: World, n: number): number | null | undefined {
  return allParts(w.db).find((p) => p.parent === ID && p.n === n)?.plan
}

async function briefed(w: World, id: number, brief: string, log: string[], wire = watched(log, w.root, id)): Promise<void> {
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, brief), undefined, undefined, wire)
}

function pushed(w: World, plan: number): void {
  pushedRow(w.db, { plan, step: 6, seat: 'typescript_specialist', diff_digest: 'd'.repeat(64),
    evidence: 'https://github.com/caliperforge/caliperforge/pull/1' }, gates(w.db, plan, 'd'.repeat(64)))
}

function landing(w: World, n: number, log: string[]): string | null {
  const id = partPlan(w, n) ?? 0
  pushed(w, id)
  const note = following(w.db, w.root, plan(w.db, id), String(n).repeat(40), watched(log, w.root, id))
  finish(w.db, plan(w.db, id))
  return note
}

test('a split is 2+ ordered parts; one part or a question is not', () => {
  expect(split(PARTS)?.map((p) => p.title)).toEqual(['file the parts', 'queue them in order'])
  expect(split(PARTS.replace(/ {2}- title: queue[\s\S]*?parent\n/, ''))).toBeNull()
  expect(split('---\noutcome: unclear\nquestion: which one?\n---\n')).toBeNull()
})

test('a colon in a part or a question still reads', () => {
  const colon = PARTS.replace('ends: two issues exist', 'ends: tests show all four cases: a 3/5 is refused')
  expect(split(colon)?.[0]?.ends).toBe('tests show all four cases: a 3/5 is refused')
  expect(unclear('---\noutcome: unclear\nquestion: which of these: a or b?\n---\n')).toBe('which of these: a or b?')
})

test('D1, D2: each part names its after, else the part before', () => {
  expect(split(AFTER(['none', 'a', 'none']))?.map((p) => p.after)).toEqual(['none', 'a', 'none'])
  expect(split(AFTER(['none', 'A', 'none']))?.map((p) => p.after)).toEqual(['none', 'a', 'none'])
  expect(split(AFTER(['none', 'A', 'none']))).toEqual(split(AFTER(['none', 'a', 'none'])))
  expect(split(PARTS)?.map((p) => p.after)).toEqual(['none', 'a'])
  expect(split(AFTER([null, null, null, null]))?.map((p) => p.after)).toEqual(['none', 'a', 'b', 'c'])
  expect(split(AFTER([null, 'none', null]))?.map((p) => p.after)).toEqual(['none', 'none', 'b'])
})

test('D3: an after on itself, a later part or no part is no split', () => {
  for (const after of [['none', 'c', 'none'], ['a', 'none', 'none'], ['none', 'none', 'c'], ['none', 'z', 'none'], ['none', 'none', 'ab'],
    ['none', 'none', 'C'], ['B', 'none', 'none'], ['none', "''", 'none']]) {
    expect(split(AFTER(after))).toBeNull()
  }
})

test('D1: a list on after: is refused for that line', () => {
  const refused = shape(AFTER(['none', 'a, b']), '# t\n', '')
  expect(refused?.span).toBe('after:')
  expect(refused?.reason).toMatch(/^part b's after: a, b /)
})

test('D2: an after split() rejects is refused for its line', () => {
  for (const after of [['none', 'c', 'none'], ['a', 'none', 'none'], ['none', 'none', 'c'], ['none', 'z', 'none'], ['none', 'none', 'ab'],
    ['none', 'none', 'C'], ['B', 'none', 'none'], ['none', "''", 'none'], ['none', '[a, b]']]) {
    const refused = shape(AFTER(after), '# t\n', '')
    expect(refused?.span).toBe('after:')
    expect(refused?.reason).not.toContain('title')
  }
})

test('D4: an after split() reads is not refused for it', () => {
  for (const reply of [AFTER(['none', 'A', 'none']), AFTER([null, 'none', null]), PARTS]) {
    expect(split(reply)).not.toBeNull()
    expect(shape(reply, '# t\n', '')?.span).not.toBe('after:')
  }
})

test('past five files besides tests a brief is wide', () => {
  const five = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']
  expect(wide(BRIEF_OF([...five, 'tests/a.test.ts', 'x.test.ts', 'fixtures/y.md']))).toBeNull()
  expect(wide(BRIEF_OF([...five, 'f.ts']))).toBe(6)
})

test('the digest files step 3 fills do not count toward the five', () => {
  const five = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']
  const digests = ['rules.seed.sql:105-143', 'rules/roster/brief_writer.yaml']
  expect(wide(BRIEF_OF([...five, ...digests]))).toBeNull()
  expect(wide(BRIEF_OF([...five, 'f.ts', ...digests]))).toBe(6)
  expect(wide(BRIEF_OF([...five, 'rules/roster.yaml']))).toBe(6)
  expect(wide(BRIEF_OF([...five, 'rules/registry/x.yaml']))).toBe(6)
})

test('a (deleted) row does not count toward the five', () => {
  const four = ['a.ts', 'b.ts', 'c.ts', 'd.ts']
  const gone = [...Array(11).keys()].map((i) => `g${String(i)}.ts (deleted)`)
  expect(wide(BRIEF_OF([...four, ...gone]))).toBeNull()
  expect(wideTicket(`**Files:**\n${[...four, ...gone].map((p) => `- ${p}`).join('\n')}\n`)).toBeNull()
  expect(wide(BRIEF_OF([...four, 'e.ts', 'f.ts', ...gone]))).toBe(6)
})

test('an internal split files parts, first queued, parent unbuilt', async () => {
  const w = mine()
  const log: string[] = []
  await briefed(w, ID, PARTS, log)
  expect(log).toEqual([
    'file caliperforge/caliperforge 34a: file the parts',
    'file caliperforge/caliperforge 34b: queue them in order',
    'comment caliperforge/caliperforge#34',
  ])
  expect(plan(w.db, ID)).toMatchObject({ state: 'done', step: 1 })
  expect(runRows(w.db).filter((r) => r.plan === ID && r.step >= 2)).toHaveLength(0)
  const parts = allParts(w.db).filter((p) => p.parent === ID)
  expect(parts.map((p) => [p.n, p.url.split('/').at(-1), p.plan === null])).toEqual([[0, '901', false], [1, '902', true]])
  const first = parts[0]?.plan ?? 0
  expect(ofKind(w.db, 'filed').map((e) => ({ plan: e.plan, actor: e.actor }))).toEqual([{ plan: first, actor: 'split' }])
  expect(plan(w.db, first)).toMatchObject({ state: 'queued', step: 0, priority: plan(w.db, ID).priority, lane: 'machine',
    origin: 'https://github.com/caliperforge/caliperforge/issues/901' })
  expect(maybe(w.root, first, 'ask.md')).toMatch(/^# 34a: file the parts\n\n\*\*What:\*\* the machine files each part/)
  expect(allParts(w.db).find((p) => p.n === 1)).toMatchObject({ body: expect.stringContaining('After: #901') as unknown })
  expect(parts[0]?.body).not.toContain('**Question:**')
  expect(maybe(w.root, first, 'ask.md')).not.toContain('## Output of part')
  expect(maybe(w.root, first, 'ask.md')).not.toContain("## Files the parent's brief read")
})

/** The stub, its brief writer opening `paths` in the parent's checkout. */
function reading(w: World, paths: string[], brief: string): Provider {
  const inner = stub(CARRIED, 0, undefined, undefined, brief)
  const line = (path: string): string => `${JSON.stringify({ type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: join(srcDir(w.root, ID), path) } }] } })}\n`
  return { ...inner, fire: async (packet) => {
    const fired = await inner.fire(packet)
    if (packet.prompt.includes('# brief_writer')) appendFileSync(packet.transcript, paths.map(line).join(''))
    return fired
  } }
}

const READ = "\n\n## Files the parent's brief read\n\n- src/hello.ts\n"

async function readSplit(): Promise<World> {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, ID))
  await tick(w.db, w.root, reading(w, ['src/hello.ts', '../../schema/0001_init.sql', 'src/hello.ts'], PARTS), undefined, undefined, watched([], w.root, ID))
  return w
}

test("a part's ask lists the parent brief's files; one brief run", async () => {
  const w = await readSplit()
  const a = partPlan(w, 0) ?? 0
  expect(maybe(w.root, a, 'ask.md')?.endsWith(READ)).toBe(true)
  const prompts: string[] = []
  const seen = (p: Packet): void => { if (p.prompt.includes('# brief_writer')) prompts.push(p.prompt) }
  const once = (): ReturnType<typeof tick> => tick(w.db, w.root, stub(CARRIED, 0, undefined, seen), undefined, undefined, watched([], w.root, a))
  const fired = [...await once(), ...await once()]
  expect(fired.filter((f) => f.step === 1)).toMatchObject([{ plan: a, outcome: 'pass', note: 'brief_writer: brief written' }])
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain(READ)
})

test("a part queued on a landing lists the parent brief's files", async () => {
  const w = await readSplit()
  landing(w, 0, [])
  const { title, body } = allParts(w.db).find((p) => p.parent === ID && p.n === 1) ?? { title: '', body: '' }
  expect(maybe(w.root, partPlan(w, 1) ?? 0, 'ask.md')).toBe(`# ${title}\n\n${body.trimEnd()}${READ}`)
})

test('parentCarried', () => {
  const w = mine()
  put(w.root, ID, 'ask.md', `${maybe(w.root, ID, 'ask.md') ?? ''}\nBase: redesign\n`)
  parted(w.db, w.root, plan(w.db, ID), split(PARTS) ?? [], watched([], w.root, ID))
  const parts = allParts(w.db).filter((p) => p.parent === ID)
  for (const { body } of parts) expect(body).toContain('## Parent ticket\n\n# let an internal plan run')
  expect(maybe(w.root, partPlan(w, 0) ?? 0, 'ask.md')).toContain('## Parent ticket\n\n# let an internal plan run')
  expect(maybe(w.root, partPlan(w, 0) ?? 0, 'ask.md')).toMatch(/## Parent ticket[\s\S]*\nBase: redesign\n/)
})

test('parentCut', async () => {
  const w = mine()
  put(w.root, ID, 'ask.md', `${'a'.repeat(6000)}${'~'.repeat(1000)}`)
  await briefed(w, ID, PARTS, [])
  const body = allParts(w.db).find((p) => p.parent === ID && p.n === 0)?.body ?? ''
  expect(body).toContain(`## Parent ticket\n\n${'a'.repeat(6000)}\ncut, see #34`)
  expect(body).not.toContain('~')
})

test('a parent After: line gates no part', async () => {
  const w = mine()
  end(w.db, internalPlan(w.db, w.root, 77, 't', 77), 'done')
  upsertRule(w.db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: 'a'.repeat(64), loaded_at: '2026-11-23' })
  pushed(w, 77)
  put(w.root, ID, 'ask.md', '# t\n\nAfter: #77\n\n- **D1** x\n')
  await briefed(w, ID, AFTER(['none', 'none']), [])
  expect(allParts(w.db).filter((p) => p.parent === ID).map((p) => afterOf(p.body))).toEqual([[], []])
})

const TABLE = '| reason | count |\n| --- | --- |\n| slow | 3 |'

const CITING = PARTS.replace('what: the machine files each part', 'what: "the machine files each part in the #34 breakdown table"')

const commented = (w: World, body: string): Wire => ({ ...watched([], w.root, ID),
  thread: () => [{ author: { login: 'reviewer' }, body, url: 'https://github.com/caliperforge/caliperforge/issues/34#issuecomment-1' }] })

test("D1: every part carries the parent's comments", async () => {
  const w = mine()
  await briefed(w, ID, PARTS, [], commented(w, TABLE))
  const [a, b] = allParts(w.db).filter((p) => p.parent === ID)
  expect(a?.body).toContain(`## Parent comments\n\n### reviewer\n\n${TABLE}`)
  expect(b?.body).toContain(`## Parent comments\n\n### reviewer\n\n${TABLE}`)
  expect(maybe(w.root, partPlan(w, 0) ?? 0, 'ask.md')).toContain(`## Parent comments\n\n### reviewer\n\n${TABLE}`)
})

test('D2: a parent with no comments carries none', async () => {
  const w = mine()
  await briefed(w, ID, PARTS, [])
  for (const { body } of allParts(w.db).filter((p) => p.parent === ID)) expect(body).not.toContain('## Parent comments')
})

test('D3: a thread read that throws files no part', () => {
  const w = mine()
  const log: string[] = []
  const wire = { ...watched(log, w.root, ID), thread: () => { throw new Error('gh down') } }
  expect(parted(w.db, w.root, plan(w.db, ID), split(PARTS) ?? [], wire)).toMatchObject({ outcome: 'refuse', spans: ['gh'], blip: true })
  expect(log.filter((l) => l.startsWith('file '))).toEqual([])
  expect(ofKind(w.db, 'swallowed').map((e) => [e.plan, e.actor, e.message])).toEqual([[ID, 'split', 'gh down']])
})

test('D4: an After: line in a parent comment gates no part', async () => {
  const w = mine()
  await briefed(w, ID, CITING, [], commented(w, `${TABLE}\nAfter: #77, #78. On this base …`))
  const body = allParts(w.db).find((p) => p.parent === ID && p.n === 0)?.body ?? ''
  expect(body).toContain('## Parent comments')
  expect(afterOf(body)).toEqual([])
})

async function unrefilled(): Promise<{ w: World; a: number; ask: string | null }> {
  const w = mine()
  await briefed(w, ID, PARTS, [])
  const a = partPlan(w, 0) ?? 0
  return { w, a, ask: maybe(w.root, a, 'ask.md') }
}

test('D1: an older part gets the parent comments refilled', async () => {
  const { w, a, ask } = await unrefilled()
  refilled(w.db, w.root, plan(w.db, a), commented(w, TABLE))
  expect(maybe(w.root, a, 'ask.md')).toBe(`${ask?.trimEnd() ?? ''}\n\n## Parent comments\n\n### reviewer\n\n${TABLE}\n`)
})

test('D2: a refill that already holds the comments is not doubled', async () => {
  const { w, a } = await unrefilled()
  let reads = 0
  const said = commented(w, TABLE)
  const wire = { ...said, thread: (repo: string, no: number) => { reads += 1; return said.thread?.(repo, no) ?? [] } }
  refilled(w.db, w.root, plan(w.db, a), wire)
  refilled(w.db, w.root, plan(w.db, a), wire)
  expect(reads).toBe(1)
  expect(maybe(w.root, a, 'ask.md')?.split('## Parent comments')).toHaveLength(2)
})

test('D3: no comments or no part leaves ask.md unchanged', async () => {
  const { w, a, ask } = await unrefilled()
  refilled(w.db, w.root, plan(w.db, a), { ...watched([], w.root, a), thread: () => [] })
  expect(maybe(w.root, a, 'ask.md')).toBe(ask)
  const parent = maybe(w.root, ID, 'ask.md')
  refilled(w.db, w.root, plan(w.db, ID), commented(w, TABLE))
  expect(maybe(w.root, ID, 'ask.md')).toBe(parent)
})

test('D4: a refill read that throws fires no brief', async () => {
  const { w, a, ask } = await unrefilled()
  const wire = { ...watched([], w.root, a), thread: () => { throw new Error('gh down') } }
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  const fired = await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, PARTS), undefined, undefined, wire)
  expect(fired[0]).toMatchObject({ plan: a, step: 1, outcome: 'refuse', spans: ['threw: gh down'] })
  expect(maybe(w.root, a, 'issue.md')).toBeNull()
  expect(maybe(w.root, a, 'ask.md')).toBe(ask)
})

test('D5: a part a builder ran on keeps its ask.md', async () => {
  const { w, a, ask } = await unrefilled()
  runLogged(w.db, { plan: a, step: 2, seat: 'typescript_specialist', rule_hash: 'a'.repeat(64), provider: 'claude-agent-sdk', model: 'm', effort: 'low',
    exit: 0, fired: { usage: { input: 0, cache: 0, output: 0 }, seconds: 0, transcript_path: 't.transcript.jsonl' } })
  refilled(w.db, w.root, plan(w.db, a), commented(w, TABLE))
  expect(maybe(w.root, a, 'ask.md')).toBe(ask)
})

test('a part landing queues the next; the last closes the parent', async () => {
  const w = mine()
  const log: string[] = []
  await briefed(w, ID, PARTS, log)
  const a = partPlan(w, 0) ?? 0
  pushed(w, a)
  expect(following(w.db, w.root, plan(w.db, a), 'a'.repeat(40), watched(log, w.root, a))).toMatch(/^part b queued as plan \d+$/)
  finish(w.db, plan(w.db, a))
  const b = partPlan(w, 1) ?? 0
  expect(maybe(w.root, b, 'ask.md')).toContain('After: #901')
  expect(ofKind(w.db, 'filed').map((e) => ({ plan: e.plan }))).toEqual([{ plan: a }, { plan: b }])
  pushed(w, b)
  expect(following(w.db, w.root, plan(w.db, b), 'b'.repeat(40), watched(log, w.root, b))).toBe('the last part landed; #34 closed')
  expect(log.at(-1)).toBe('close caliperforge/caliperforge#34 bbbbbbb')
  expect(following(w.db, w.root, plan(w.db, ID), 'c'.repeat(40), watched(log, w.root, ID))).toBeNull()
})

test('D3: a close that throws is said and logged on the parent', async () => {
  const w = mine()
  await briefed(w, ID, PARTS, [])
  landing(w, 0, [])
  const b = partPlan(w, 1) ?? 0
  pushed(w, b)
  const wire = { ...watched([], w.root, b), close: () => { throw new Error('gh down') } }
  expect(following(w.db, w.root, plan(w.db, b), 'b'.repeat(40), wire)).toBe('the last part landed; closing #34 failed: gh down')
  expect(ofKind(w.db, 'swallowed').map((e) => [e.plan, e.actor, e.message])).toEqual([[ID, 'split', 'gh down']])
})

const CI_RUN = 'https://github.com/caliperforge/caliperforge/actions/runs/1'
const KEYCHAIN_RUN = 'https://github.com/caliperforge/caliperforge/actions/runs/307'
const WORKFLOW = '.github/workflows/keychain-307.yml'

/** Part a, pushed, its hand-back owing keychain-307 as `ci`, its board `board`. */
async function boarded(w: World, board: string | null): Promise<number> {
  await briefed(w, ID, PARTS, [])
  const a = partPlan(w, 0) ?? 0
  put(w.root, a, 'step-2.handback.md', `---\ndone:\n  - id: D1\n    status: ci\n    pointer: ${WORKFLOW}\n---\n`)
  mkdirSync(join(srcDir(w.root, a), '.github/workflows'), { recursive: true })
  writeFileSync(join(srcDir(w.root, a), WORKFLOW), 'name: keychain-307\non: push\n')
  if (board !== null) put(w.root, a, 'ci.json', board)
  pushed(w, a)
  return a
}

const BOARD = `${JSON.stringify([
  { workflow: 'CI', status: 'completed', conclusion: 'success', gates: true, url: CI_RUN },
  { workflow: 'keychain-307', status: 'completed', conclusion: 'success', gates: false, url: KEYCHAIN_RUN },
  { workflow: 'lint', status: 'completed', conclusion: 'success', gates: false },
])}\n`

const downloads = (calls: string[][]): Wire['runs'] => (args) => {
  calls.push(args)
  mkdirSync(args.at(-1) ?? '', { recursive: true })
  writeFileSync(join(args.at(-1) ?? '', 'results.md'), 'ok\n')
  return ''
}

test('a landing logs its runs and hands owed artifacts on', async () => {
  const w = mine()
  const a = await boarded(w, BOARD)
  const calls: string[][] = []
  expect(following(w.db, w.root, plan(w.db, a), 'a'.repeat(40), { ...watched([], w.root, a), runs: downloads(calls) })).toMatch(/^part b queued as plan \d+$/)
  expect(ofKind(w.db, 'landed.run').map((e) => [e.plan, e.actor, e.message])).toEqual([[a, 'split', 'CI'], [a, 'split', 'keychain-307']])
  expect(pointers(w.db, 'landed.run')).toEqual([CI_RUN, KEYCHAIN_RUN])
  const b = partPlan(w, 1) ?? 0
  const folder = join(planDir(w.root, b), 'artifacts', '307')
  expect(calls).toEqual([['run', 'download', '307', '--repo', 'caliperforge/caliperforge', '--dir', folder]])
  expect(existsSync(join(folder, 'results.md'))).toBe(true)
  expect(maybe(w.root, b, 'ask.md')?.split("\n\n## Runs on part a's landed commit\n\n")[1]).toBe(`- CI ${CI_RUN}\n- keychain-307 ${KEYCHAIN_RUN}, artifacts in ${folder}\n`)
})

test('a download that throws is said; the next part still queues', async () => {
  const w = mine()
  const a = await boarded(w, BOARD)
  const runs: Wire['runs'] = (args) => { if (args[1] === 'download') throw new Error('gh down\nmore'); return '' }
  const note = following(w.db, w.root, plan(w.db, a), 'a'.repeat(40), { ...watched([], w.root, a), runs })
  const b = partPlan(w, 1) ?? 0
  expect(note).toBe(`part b queued as plan ${String(b)}; keychain-307 artifacts for plan ${String(b)} not downloaded: gh down`)
  expect(ofKind(w.db, 'swallowed').map((e) => [e.plan, e.actor, e.message])).toEqual([[a, 'split', 'gh down']])
  expect(plan(w.db, b)).toMatchObject({ state: 'queued' })
  expect(maybe(w.root, b, 'ask.md')).toContain(`- keychain-307 ${KEYCHAIN_RUN}, artifacts not downloaded: gh down\n`)
  expect(existsSync(join(planDir(w.root, b), 'artifacts'))).toBe(false)
})

test.each([null, '[]\n'])('a landing with board %j relays nothing', async (board) => {
  const w = mine()
  const a = await boarded(w, board)
  const calls: string[][] = []
  following(w.db, w.root, plan(w.db, a), 'a'.repeat(40), { ...watched([], w.root, a), runs: downloads(calls) })
  const b = allParts(w.db).find((p) => p.parent === ID && p.n === 1)
  expect(ofKind(w.db, 'landed.run')).toEqual([])
  expect(calls).toEqual([])
  expect(maybe(w.root, b?.plan ?? 0, 'ask.md')).toBe(`# ${b?.title ?? ''}\n\n${b?.body ?? ''}`)
})

/** Part a landed with nothing relayed, its board since filled and its `src/` reaped; part b queued on a cloned checkout. */
async function unrelayedB(w: World, finished = true): Promise<number> {
  const a = await boarded(w, null)
  following(w.db, w.root, plan(w.db, a), 'a'.repeat(40), watched([], w.root, a))
  if (finished) finish(w.db, plan(w.db, a))
  put(w.root, a, 'ci.json', BOARD)
  rmSync(join(planDir(w.root, a), 'src'), { recursive: true })
  const b = partPlan(w, 1) ?? 0
  mkdirSync(join(srcDir(w.root, b), '.git'))
  mkdirSync(join(srcDir(w.root, b), '.github/workflows'), { recursive: true })
  writeFileSync(join(srcDir(w.root, b), WORKFLOW), 'name: keychain-307\non: push\n')
  return b
}

test("an earlier landing's runs reach its waiter once", async () => {
  const w = mine()
  const b = await unrelayedB(w)
  const ask = maybe(w.root, b, 'ask.md') ?? ''
  const calls: string[][] = []
  expect(unrelayed(w.db, w.root, downloads(calls))).toEqual([])
  const folder = join(planDir(w.root, b), 'artifacts', '307')
  expect(calls).toEqual([['run', 'download', '307', '--repo', 'caliperforge/caliperforge', '--dir', folder]])
  expect(existsSync(join(folder, 'results.md'))).toBe(true)
  const relayedAsk = `${ask.trimEnd()}\n\n## Runs on part a's landed commit\n\n- CI ${CI_RUN}\n- keychain-307 ${KEYCHAIN_RUN}, artifacts in ${folder}\n`
  expect(maybe(w.root, b, 'ask.md')).toBe(relayedAsk)
  unrelayed(w.db, w.root, downloads(calls))
  expect(calls).toHaveLength(1)
  expect(maybe(w.root, b, 'ask.md')).toBe(relayedAsk)
})

test.each([
  { by: 'a finished waiter', finished: true, set: (w: World, b: number) => { end(w.db, b, 'done') } },
  { by: 'an unlanded part', finished: false, set: () => undefined },
  { by: 'an uncloned waiter', finished: true, set: (w: World, b: number) => { rmSync(join(srcDir(w.root, b), '.git'), { recursive: true }) } },
])('nothing is relayed to $by', async ({ finished, set }) => {
  const w = mine()
  const b = await unrelayedB(w, finished)
  set(w, b)
  const ask = maybe(w.root, b, 'ask.md')
  const calls: string[][] = []
  expect(unrelayed(w.db, w.root, downloads(calls))).toEqual([])
  expect(calls).toEqual([])
  expect(maybe(w.root, b, 'ask.md')).toBe(ask)
})

test('a late download that throws is returned', async () => {
  const w = mine()
  const b = await unrelayedB(w)
  const runs: Wire['runs'] = () => { throw new Error('gh down') }
  expect(unrelayed(w.db, w.root, runs)).toEqual([`keychain-307 artifacts for plan ${String(b)} not downloaded: gh down`])
})

test('D1, D2: a re-split part closes and its grandparent goes on', async () => {
  const w = mine()
  internalPlan(w.db, w.root, 3, 'the parent', 33)
  addPart(w.db, { parent: 3, n: 0, url: 'https://github.com/caliperforge/caliperforge/issues/34', title: 't', body: 'b', plan: ID })
  addPart(w.db, { parent: 3, n: 1, url: 'https://github.com/caliperforge/caliperforge/issues/35', title: 't', body: 'b', after: 0 })
  finish(w.db, plan(w.db, 3))
  const log: string[] = []
  await briefed(w, ID, PARTS, log)
  expect(log).toEqual([
    'file caliperforge/caliperforge 34a: file the parts',
    'file caliperforge/caliperforge 34b: queue them in order',
    'comment caliperforge/caliperforge#34',
  ])
  expect(plan(w.db, ID)).toMatchObject({ state: 'done', step: 1 })
  const a = partPlan(w, 0) ?? 0
  pushed(w, a)
  following(w.db, w.root, plan(w.db, a), 'a'.repeat(40), watched(log, w.root, a))
  finish(w.db, plan(w.db, a))
  const b = partPlan(w, 1) ?? 0
  pushed(w, b)
  expect(following(w.db, w.root, plan(w.db, b), 'b'.repeat(40), watched(log, w.root, b)))
    .toMatch(/^the last part landed; #34 closed; part b queued as plan \d+$/)
  expect(log.at(-1)).toBe('close caliperforge/caliperforge#34 bbbbbbb')
})

test('D1-D3: a re-split part takes the plan its issue has', async () => {
  const w = mine()
  internalPlan(w.db, w.root, 3, 'the parent', 33)
  addPart(w.db, { parent: 3, n: 0, url: 'https://github.com/caliperforge/caliperforge/issues/34', title: 't', body: 'b', plan: ID })
  addPart(w.db, { parent: 3, n: 1, url: 'https://github.com/caliperforge/caliperforge/issues/35', title: 't', body: 'b', after: 0 })
  finish(w.db, plan(w.db, 3))
  await briefed(w, ID, PARTS, [])
  landing(w, 0, [])
  const b = partPlan(w, 1) ?? 0
  pushed(w, b)
  internalPlan(w.db, w.root, 9, 'already queued', 35)
  const ask = maybe(w.root, 9, 'ask.md')
  expect(following(w.db, w.root, plan(w.db, b), 'b'.repeat(40), watched([], w.root, b))).toMatch(/; part b queued as plan 9$/)
  expect(allParts(w.db).find((p) => p.parent === 3 && p.n === 1)?.plan).toBe(9)
  expect(allPlans(w.db).filter((p) => p.origin?.endsWith('/issues/35'))).toHaveLength(1)
  expect(plan(w.db, 9)).toMatchObject({ state: 'queued', step: 0 })
  expect(maybe(w.root, 9, 'ask.md')).toBe(ask)
  expect(ofKind(w.db, 'filed').filter((e) => e.plan === 9)).toEqual([])
})

test('D1, D2, D6: free parts start; only waiters name their issue', async () => {
  const w = mine()
  const log: string[] = []
  const said: string[] = []
  await briefed(w, ID, AFTER(['none', 'a', 'none']), log, { ...watched(log, w.root, ID), comment: (...a) => void said.push(a[2]) })
  expect(log.filter((l) => l.startsWith('file '))).toHaveLength(3)
  const parts = allParts(w.db).filter((p) => p.parent === ID)
  expect(parts.map((p) => [p.after, p.plan === null ? null : plan(w.db, p.plan).state, p.body.includes('After:')])).toEqual([[null, 'queued', false], [0, null, true], [null, 'queued', false]])
  expect(parts[1]?.body).toContain('After: #901')
  expect(said).toEqual([expect.stringContaining('#901, #903 started; #902 waits on #901.') as unknown])
})

test('D3, D4: a landing queues its waiters; the parent closes once', async () => {
  const w = mine()
  const log: string[] = []
  await briefed(w, ID, AFTER(['none', 'a', 'none']), log)
  expect(landing(w, 2, log)).toBeNull()
  expect({ plan: partPlan(w, 1) }).toEqual({ plan: null })
  expect(landing(w, 0, log)).toMatch(/^part b queued as plan \d+$/)
  expect(landing(w, 2, log)).toBeNull()
  expect(log.filter((l) => l.startsWith('close '))).toEqual([])
  expect(landing(w, 1, log)).toBe('the last part landed; #34 closed')
  expect(log.filter((l) => l.startsWith('close '))).toEqual(['close caliperforge/caliperforge#34 1111111'])
})

function waiting902(w: World): void {
  recordListing(w.db, 'caliperforge/caliperforge', [{ number: 902, title: 't', body: 'After: #901',
    url: 'https://github.com/caliperforge/caliperforge/issues/902', labels: [{ name: 'lane:machine' }], createdAt: '2026-09-27T00:00:00Z', closedAt: null,
    stateReason: null }], false)
}

function landedWithout(w: World, n: number): number {
  const id = partPlan(w, n) ?? 0
  pushed(w, id)
  finish(w.db, plan(w.db, id))
  return id
}

test('D4: a part released early is not queued again; parent closes', async () => {
  const w = mine()
  const log: string[] = []
  await briefed(w, ID, AFTER(['none', 'a', 'none']), log)
  waiting902(w)
  const a = landedWithout(w, 0)
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(following(w.db, w.root, plan(w.db, a), '0'.repeat(40), watched(log, w.root, a))).toBeNull()
  expect(landing(w, 1, log)).toBeNull()
  expect(landing(w, 2, log)).toBe('the last part landed; #34 closed')
  expect(log.filter((l) => l.startsWith('close '))).toHaveLength(1)
})

test('D1, D2: a closed After: waits for its plan to land', async () => {
  const w = mine()
  await briefed(w, ID, AFTER(['none', 'a']), [])
  waiting902(w)
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(partPlan(w, 1)).toBeNull()
  expect(ofKind(w.db, 'unblocked')).toEqual([])
  const a = partPlan(w, 0) ?? 0
  put(w.root, a, 'ask.md', `${maybe(w.root, a, 'ask.md') ?? ''}\n**Output:** ~/cf_work/2519/\n`)
  landedWithout(w, 0)
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  const b = partPlan(w, 1)
  expect(ofKind(w.db, 'unblocked').map((e) => ({ plan: e.plan, message: e.message }))).toEqual([{ plan: b, message: '#901 closed' }])
  expect(maybe(w.root, b ?? 0, 'ask.md')).not.toContain('## Output of part')
})

test('a part After a research part queues once it ends done', async () => {
  const w = mine()
  await briefed(w, ID, AFTER(['none', 'a']), [])
  waiting902(w)
  const a = partPlan(w, 0) ?? 0
  w.db.exec(`UPDATE plans SET template = 'research' WHERE id = ${String(a)}`)
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(plan(w.db, a)).toMatchObject({ state: 'queued' })
  expect(partPlan(w, 1)).toBeNull()
  put(w.root, a, 'ask.md', `${maybe(w.root, a, 'ask.md') ?? ''}\n**Output:** ~/cf_work/2519/\n`)
  end(w.db, a, 'done')
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  const b = partPlan(w, 1) ?? 0
  expect(plan(w.db, b)).toMatchObject({ state: 'queued' })
  expect(ofKind(w.db, 'unblocked').map((e) => ({ plan: e.plan, message: e.message }))).toEqual([{ plan: b, message: '#901 closed' }])
  expect(maybe(w.root, b, 'ask.md')).not.toContain('## Output of part')
})

test('a part After an unpushed done pr_path part stays unqueued', async () => {
  const w = mine()
  await briefed(w, ID, AFTER(['none', 'a']), [])
  waiting902(w)
  end(w.db, partPlan(w, 0) ?? 0, 'done')
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(partPlan(w, 1)).toBeNull()
})

const MOVED = 'https://github.com/caliperforge/fuzz-bench/issues/61'

function noted(w: World, id: number, output: string): void {
  logged(w.db, { plan: id, kind: 'build', actor: 'typescript_specialist', outcome: 'pass',
    message: `cf gh refile caliperforge/caliperforge#901 caliperforge/fuzz-bench: ${output}`, pointer: null, run: null })
}

test.each([
  { by: 'refile()', recorded: (w: World) => {
    refile(w.db, w.root, 'caliperforge/caliperforge#901', 'caliperforge/fuzz-bench',
      (args) => args[0] === 'repo' ? { hasIssuesEnabled: true } : { title: 't', body: 'b', labels: [] }, () => `${MOVED}\n`)
  } },
  { by: 'a step note', recorded: (w: World) => { noted(w, partPlan(w, 0) ?? 0, MOVED) } },
])('a part After a refiled part queues once the move lands: $by', async ({ recorded }) => {
  const w = mine()
  await briefed(w, ID, AFTER(['none', 'a']), [])
  waiting902(w)
  recorded(w)
  end(w.db, partPlan(w, 0) ?? 0, 'done')
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(partPlan(w, 1)).toBeNull()
  const { pipe_id, lane, seat } = plan(w.db, ID)
  putPlan(w.db, { id: 99, pipe_id, target_id: null, template: 'pr_path', state: 'running',
    queued_at: '2026-11-08T00:00:00.000Z', step: 6, retries: 0, lane, seat, origin: MOVED })
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(partPlan(w, 1)).toBeNull()
  pushed(w, 99)
  finish(w.db, plan(w.db, 99))
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  const b = partPlan(w, 1) ?? 0
  expect(plan(w.db, b)).toMatchObject({ state: 'queued' })
  const measured = measure(w.db, w.root, plan(w.db, b))
  expect(measured).toMatchObject({ outcome: 'pass' })
  expect(measured.held).toBeUndefined()
})

test('a part After a part moved to a fork stays unqueued', async () => {
  const w = mine()
  await briefed(w, ID, AFTER(['none', 'a']), [])
  waiting902(w)
  const a = partPlan(w, 0) ?? 0
  noted(w, a, 'Fork: caliperforge/atelier')
  end(w.db, a, 'done')
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(partPlan(w, 1)).toBeNull()
})

test('D5: a split whose parts all say none queues them at once', async () => {
  const w = mine()
  await briefed(w, ID, AFTER(['none', 'none']), [])
  expect(allParts(w.db).filter((p) => p.parent === ID && p.plan !== null && plan(w.db, p.plan).state === 'queued')).toHaveLength(2)
})

test('D1: an approved outside split files our parts on asm/<plan>', async () => {
  const out = world()
  approve(out.db, out.target)
  git(join(out.root, 'remotes/acme/widget'), ['branch', 'widget-12-a1'])
  put(out.root, 1, 'ask.md', `${maybe(out.root, 1, 'ask.md') ?? ''}\nBase: widget-12-a1\n**Base:** widget-12-a1\n`)
  const log: string[] = []
  await briefed(out, 1, PARTS, log)
  expect(log).toEqual([`send src ${maybe(out.root, 1, 'base.sha')?.trim() ?? ''}:refs/heads/asm/1`,
    'file caliperforge/caliperforge p1a: file the parts', 'file caliperforge/caliperforge p1b: queue them in order'])
  expect(plan(out.db, 1)).toMatchObject({ state: 'done' })
  const parts = allParts(out.db).filter((p) => p.parent === 1)
  for (const { body } of parts) expect(body).toMatch(/Internal only[\s\S]*asm\/1/)
  for (const { body } of parts) expect(body).not.toContain('Base:')
  const a = parts[0]?.plan ?? 0
  expect(plan(out.db, a)).toMatchObject({ target_id: 1 })
  expect(maybe(out.root, a, 'ask.md')).toContain('## Parent ticket')
  expect(maybe(out.root, a, 'ask.md')).not.toContain('Base:')
  expect(onto(out.db, out.root, plan(out.db, a))).toBe('asm/1')
  expect(assembly(out.db, plan(out.db, a))?.branch).toBe('asm/1')
  const url = 'https://github.com/caliperforge/caliperforge/issues/9'
  addPart(out.db, { parent: a, n: 0, url, title: 't', body: 'b' })
  const grand = plan(out.db, queuePart(out.db, plan(out.db, a), 0, url, 'machine', 'typescript_specialist'))
  expect(assembly(out.db, grand)?.branch).toBe('asm/1')
  expect(assembly(out.db, { ...grand, target_id: null })?.branch).toBe('asm/1')
})

test('an outside split whose asm branch send throws files no part', () => {
  const out = world()
  approve(out.db, out.target)
  put(out.root, 1, 'base.sha', `${'b'.repeat(40)}\n`)
  const log: string[] = []
  const wire = { ...watched(log, out.root, 1), send: () => { throw new Error('push refused') } }
  expect(parted(out.db, out.root, plan(out.db, 1), split(PARTS) ?? [], wire)).toMatchObject({ outcome: 'refuse', spans: ['gh'], blip: true })
  expect(log.filter((l) => l.startsWith('file '))).toEqual([])
  expect(allParts(out.db).filter((p) => p.parent === 1)).toEqual([])
})

test('an outside split sends asm/<plan> at its Base: branch\'s head', () => {
  const out = world()
  approve(out.db, out.target)
  checkout(out.root, 1, 'acme/widget', 'widget-12-a1')
  const upstream = join(out.root, 'remotes/acme/widget')
  git(upstream, ['checkout', '-q', '-b', 'widget-12-a1'])
  writeFileSync(join(upstream, 'src/moved.ts'), 'export const moved = 1\n')
  git(upstream, ['add', '-A'])
  git(upstream, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'moved'])
  const head = git(upstream, ['rev-parse', 'HEAD']).trim()
  git(upstream, ['checkout', '-q', 'main'])
  put(out.root, 1, 'ask.md', `${maybe(out.root, 1, 'ask.md') ?? ''}\nBase: widget-12-a1\n`)
  const log: string[] = []
  parted(out.db, out.root, plan(out.db, 1), split(PARTS) ?? [], watched(log, out.root, 1))
  expect(log[0]).toBe(`send src ${head}:refs/heads/asm/1`)
  expect(maybe(out.root, 1, 'base.sha')).toBe(`${head}\n`)
})

const BASE = 'b'.repeat(40)

function seeding(): World {
  const out = world()
  approve(out.db, out.target)
  put(out.root, 1, 'base.sha', `${BASE}\n`)
  return out
}

test('a stale seed with no landed part is sent with +', () => {
  const out = seeding()
  const log: string[] = []
  const wire = { ...watched(log, out.root, 1), at: () => 'a'.repeat(40) }
  expect(parted(out.db, out.root, plan(out.db, 1), split(PARTS) ?? [], wire)).toMatchObject({ outcome: 'pass' })
  expect(log.filter((l) => l.startsWith('send '))).toEqual([`send src +${BASE}:refs/heads/asm/1`])
  expect(allParts(out.db).filter((p) => p.parent === 1)).toHaveLength(2)
})

test('a fork already at the base sends nothing', () => {
  const out = seeding()
  const log: string[] = []
  const wire = { ...watched(log, out.root, 1), at: () => BASE }
  expect(parted(out.db, out.root, plan(out.db, 1), split(PARTS) ?? [], wire)).toMatchObject({ outcome: 'pass' })
  expect(log.filter((l) => l.startsWith('send '))).toEqual([])
  expect(allParts(out.db).filter((p) => p.parent === 1)).toHaveLength(2)
})

test('a landed part keeps a plain send; its refusal files no part', () => {
  const out = seeding()
  const url = 'https://github.com/caliperforge/caliperforge/issues/9'
  addPart(out.db, { parent: 1, n: 0, url, title: 't', body: 'b' })
  const a = queuePart(out.db, plan(out.db, 1), 0, url, 'machine', 'typescript_specialist')
  upsertRule(out.db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: 'a'.repeat(64), loaded_at: '2026-11-23' })
  pushed(out, a)
  finish(out.db, plan(out.db, a))
  const log: string[] = []
  const seen = watched(log, out.root, 1)
  const wire = { ...seen, at: () => 'a'.repeat(40),
    send: (dir: string, branch: string) => { seen.send(dir, branch); throw new Error('non-fast-forward') } }
  expect(parted(out.db, out.root, plan(out.db, 1), split(PARTS) ?? [], wire)).toMatchObject({ outcome: 'refuse', spans: ['gh'], blip: true })
  expect(log).toEqual([`send src ${BASE}:refs/heads/asm/1`])
  expect(allParts(out.db).filter((p) => p.parent === 1)).toHaveLength(1)
})

test('D2: an unapproved outside split files nothing and waits', () => {
  const out = world()
  const log: string[] = []
  expect(parted(out.db, out.root, plan(out.db, 1), split(PARTS) ?? [], watched(log, out.root, 1))).toMatchObject({ outcome: 'needs_ceo' })
  expect(log).toEqual([])
  expect(maybe(out.root, 1, 'question.md')).toMatch(/split by the COO[\s\S]*a\. file the parts/)
})

const BUILD = ['  - title: build it', '    what: w', '    why: y', '    ends: e', '    after: none']
const COUNT = ['  - title: count it', '    what: count the runs', '    why: y', '    ends: the numbers are written', '    after: none',
  '    measure: runs a day, by cf measure']
const FENCE = (...parts: string[][]): string => ['---', 'outcome: split', 'parts:', ...parts.flat(), '---', ''].join('\n')

test('a measure part on our repo is one COO gate; the rest build', () => {
  const w = mine()
  const log: string[] = []
  const parts = split(FENCE(BUILD, COUNT)) ?? []
  parted(w.db, w.root, plan(w.db, ID), parts, watched(log, w.root, ID))
  parted(w.db, w.root, plan(w.db, ID), parts, watched(log, w.root, ID))
  expect(log.filter((l) => l.startsWith('file '))).toEqual(['file caliperforge/caliperforge 34a: build it'])
  const a = partPlan(w, 0) ?? 0
  expect(allPlans(w.db).filter((p) => p.id !== ID).map((p) => [p.id, p.template])).toEqual([[a, 'pr_path']])
  expect(allParts(w.db).filter((p) => p.parent === ID).map((p) => p.n)).toEqual([0])
  expect(maybe(w.root, ID, 'ask.md')?.match(/^COO gate: .*$/gm)).toEqual(['COO gate: count it: runs a day, by cf measure; ends: the numbers are written'])
})

test('a lone measure part on our repo waits for the COO', () => {
  const w = mine()
  const log: string[] = []
  expect(parted(w.db, w.root, plan(w.db, ID), split(FENCE(COUNT)) ?? [], watched(log, w.root, ID))).toEqual({ outcome: 'needs_ceo',
    spans: ['split'], note: 'every part is a COO gate: count it: runs a day, by cf measure: 1 parts wait for the COO' })
  expect(log).toEqual([])
  expect(allParts(w.db).filter((p) => p.parent === ID)).toEqual([])
  expect(maybe(w.root, ID, 'question.md')).toContain(`a. count it\n**What:** count the runs\n**Why:** y\n**When it ends:** the numbers are written\n${MEASURE} runs a day, by cf measure`)
})

const FUZZ = 'export const fuzz = 1\n'

/** The parent's checkout with `src/fuzz.ts` written by a builder run, split into `parts`; returns the parts' plans. */
function builtSplit(w: World, parts: string): [number, number] {
  checkout(w.root, ID, SELF, 'p2-parent')
  writeFileSync(join(srcDir(w.root, ID), 'src/fuzz.ts'), FUZZ)
  upsertRule(w.db, { id: 'typescript_specialist', kind: 'roster', path: 'seats/typescript_specialist', content_hash: 'a'.repeat(64), loaded_at: '2026-11-23' })
  runLogged(w.db, { plan: ID, step: 2, seat: 'typescript_specialist', rule_hash: 'a'.repeat(64), provider: 'claude-agent-sdk', model: 'm', effort: 'low',
    exit: 0, fired: { usage: { input: 0, cache: 0, output: 0 }, seconds: 0, transcript_path: 't.transcript.jsonl' } })
  parted(w.db, w.root, plan(w.db, ID), split(parts) ?? [], watched([], w.root, ID))
  return [partPlan(w, 0) ?? 0, partPlan(w, 1) ?? 0]
}

test('the first part is cut holding the parent builder\'s diff', () => {
  const w = mine()
  const [a, b] = builtSplit(w, FENCE(BUILD, BUILD))
  for (let cut = 0; cut < 2; cut++) {
    checkout(w.root, a, SELF, 'p3-part')
    expect(readFileSync(join(srcDir(w.root, a), 'src/fuzz.ts'), 'utf8')).toBe(FUZZ)
  }
  expect(maybe(w.root, b, PARENT)).toBeNull()
  const bare = mine()
  parted(bare.db, bare.root, plan(bare.db, ID), split(FENCE(BUILD, BUILD)) ?? [], watched([], bare.root, ID))
  expect(maybe(bare.root, ID, PARENT)).toBeNull()
})

test('a measure part leaves the parent diff to the next part', () => {
  const w = mine()
  const [a, b] = builtSplit(w, FENCE(COUNT, BUILD))
  expect(maybe(w.root, a, PARENT)).toBeNull()
  expect(maybe(w.root, b, PARENT)).toContain('+export const fuzz = 1')
})

test('a first part released later still takes the parent diff', () => {
  const w = mine()
  put(w.root, ID, PARENT, FUZZ)
  addPart(w.db, { parent: ID, n: 0, url: 'https://github.com/caliperforge/caliperforge/issues/901', title: 't', body: '**What:** w\n**Measure:** count it' })
  addPart(w.db, { parent: ID, n: 1, url: 'https://github.com/caliperforge/caliperforge/issues/902', title: 't', body: 'After: #901', after: 0 })
  waiting902(w)
  released(w.db, w.root, 'caliperforge/caliperforge', new Set())
  expect(maybe(w.root, partPlan(w, 1) ?? 0, PARENT)).toBe(FUZZ)
})

test('a parent diff that does not apply refuses the checkout', () => {
  const w = mine()
  put(w.root, ID, PARENT, 'diff --git a/src/gone.ts b/src/gone.ts\n--- a/src/gone.ts\n+++ b/src/gone.ts\n@@ -1 +1 @@\n-a\n+b\n')
  expect(() => checkout(w.root, ID, SELF, 'p2-part')).toThrow(/^parent\.diff does not apply: [\s\S]*src\/gone\.ts/)
  expect(existsSync(join(planDir(w.root, ID), 'src'))).toBe(false)
  expect(maybe(w.root, ID, 'base.sha')).toBeNull()
})

function forced(): { w: World; a: number } {
  const w = mine()
  parted(w.db, w.root, plan(w.db, ID), split(FENCE(BUILD, COUNT)) ?? [], watched([], w.root, ID))
  const a = partPlan(w, 0) ?? 0
  w.db.exec(`UPDATE plans SET template = 'research', lane = 'research' WHERE id = ${String(a)}`)
  return { w, a }
}

test('a part the measurer sent to build stays on build', () => {
  const { w, a } = forced()
  const parent = plan(w.db, ID)
  const lane = parent.lane ?? 'machine'
  put(w.root, a, 'ask.md', `${maybe(w.root, a, 'ask.md') ?? ''}\n${WHY}\n\nit reads the built binary\n`)
  expect(built(w.db, w.root, a, UNBUILT)).toBe(lane)
  expect(plan(w.db, a)).toMatchObject({ template: parent.template, pipe_id: parent.pipe_id, lane, state: 'queued', step: 0 })
  expect(ofKind(w.db, 'return').map((e) => [e.plan, e.message])).toEqual([[a, `research → ${lane}: the measurer needs a build`]])
  expect(plan(w.db, a)).toMatchObject({ template: parent.template, lane })
})

test('an outside measure part is one COO gate on the parent', () => {
  const out = world()
  approve(out.db, out.target)
  put(out.root, 1, 'base.sha', `${'b'.repeat(40)}\n`)
  const log: string[] = []
  const parts = split(FENCE(BUILD, COUNT, ['  - title: use it', '    what: w', '    why: y', '    ends: e', '    after: b'])) ?? []
  parted(out.db, out.root, plan(out.db, 1), parts, watched(log, out.root, 1))
  expect(parted(out.db, out.root, plan(out.db, 1), parts, watched(log, out.root, 1))).toMatchObject({ outcome: 'pass' })
  expect(log.filter((l) => l.startsWith('file '))).toEqual(['file caliperforge/caliperforge p1a: build it', 'file caliperforge/caliperforge p1c: use it'])
  const rows = allParts(out.db).filter((p) => p.parent === 1)
  expect(rows.map((p) => [p.n, p.plan === null ? null : plan(out.db, p.plan).state, p.body.includes('After:')])).toEqual([[0, 'queued', false], [2, 'queued', false]])
  expect(maybe(out.root, 1, 'ask.md')?.match(/^COO gate: .*$/gm)).toEqual(['COO gate: count it: runs a day, by cf measure; ends: the numbers are written'])
})

test('an outside lone measure part waits for the COO', () => {
  const out = world()
  approve(out.db, out.target)
  const log: string[] = []
  expect(parted(out.db, out.root, plan(out.db, 1), split(FENCE(COUNT)) ?? [], watched(log, out.root, 1))).toEqual({ outcome: 'needs_ceo',
    spans: ['split'], note: 'every part is a COO gate: count it: runs a day, by cf measure: 1 parts wait for the COO' })
  expect(log).toEqual([])
  expect(allParts(out.db).filter((p) => p.parent === 1)).toEqual([])
  expect(maybe(out.root, 1, 'question.md')).toContain('a. count it\n**What:** count the runs')
  expect(maybe(out.root, 1, 'question.md')).toContain(`${MEASURE} runs a day, by cf measure`)
})

test('a gated parent issue is told its jobs and its COO gate', () => {
  const w = mine()
  const said: string[] = []
  parted(w.db, w.root, { ...plan(w.db, ID), target_id: 1 }, split(FENCE(BUILD, COUNT)) ?? [],
    { ...watched([], w.root, ID), comment: (...args) => void said.push(args[2]) })
  expect(said).toEqual(['The brief writer found this is 2 jobs, not one: #901, the COO gate "count it". #901 started. This issue closes when every filed part lands.'])
})

test('a wide internal brief goes back to the brief writer', async () => {
  const w = mine()
  const paths = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map((p) => `src/${p} (new)`)
  const log: string[] = []
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched(log, w.root, ID))
  const fired = await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, wideBrief(paths)), undefined, undefined, watched(log, w.root, ID))
  expect(fired[0]).toMatchObject({ step: 1, outcome: 'refuse', spans: ['brief.wide'] })
  expect(maybe(w.root, ID, 'refusal.md')).toContain('answer with the split fence')
  expect(maybe(w.root, ID, 'issue.md')).toBeNull()
})

test('D3: a step-1 split with after: a, b is refused for it', async () => {
  const w = mine()
  const log: string[] = []
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched(log, w.root, ID))
  const fired = await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, AFTER(['none', 'a, b'])), undefined, undefined, watched(log, w.root, ID))
  expect(fired[0]).toMatchObject({ step: 1, outcome: 'refuse', spans: ['after:'] })
  expect(maybe(w.root, ID, 'refusal.md')).toContain("part b's after: a, b")
  expect(maybe(w.root, ID, 'refusal.md')).not.toContain("the title is not the ask's")
  expect(maybe(w.root, ID, 'split.md')).toBeNull()
  expect(maybe(w.root, ID, 'issue.md')).toBeNull()
})

async function briefPacket(ask: string): Promise<string> {
  const w = mine()
  put(w.root, ID, 'ask.md', ask)
  const prompts: string[] = []
  const seen = (p: { prompt: string }): void => { prompts.push(p.prompt) }
  const log: string[] = []
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, seen), undefined, undefined, watched(log, w.root, ID))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, seen), undefined, undefined, watched(log, w.root, ID))
  return prompts.find((p) => p.includes('The brief is exactly this')) ?? ''
}

test('D1: an ask naming six files is told to split', async () => {
  const prompt = await briefPacket(BRIEF_OF(['a', 'b', 'c', 'd', 'e', 'f'].map((p) => `src/${p}.ts`)))
  expect(prompt).toContain('# More than one job')
  expect(prompt).toContain('names 6 files')
  expect(prompt).toContain('answer with the split fence')
})

test('D2: five files plus a test, or no Files, is not told', async () => {
  const five = await briefPacket(BRIEF_OF([...['a', 'b', 'c', 'd', 'e'].map((p) => `src/${p}.ts`), 'tests/a.test.ts']))
  expect(five).toContain('tests/a.test.ts')
  expect(five).not.toContain('# More than one job')
  const none = await briefPacket('# t\n\nno files\n')
  expect(none).toContain('no files')
  expect(none).not.toContain('# More than one job')
})

test('D3: Files under the parent ticket are not counted', async () => {
  const parent = BRIEF_OF(['a', 'b', 'c', 'd', 'e', 'f'].map((p) => `src/${p}.ts`))
  const prompt = await briefPacket(`# t\n\nown text\n\n## Parent ticket\n\n${parent}`)
  expect(prompt).toContain('## Parent ticket')
  expect(prompt).not.toContain('# More than one job')
})

const SIX = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'].map((p) => `src/${p} (new)`)

async function outside(brief: string, limit?: number): Promise<{ w: World; fired: unknown }> {
  const w = world()
  approve(w.db, w.target)
  if (limit !== undefined) {
    setLimit(w.db, { repo: 'acme/widget', lines: limit, origin_kind: 'ruling', origin_ref: 't', set_at: '2026-09-26' })
  }
  await tick(w.db, w.root, stub(CARRIED))
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, brief)))[0]
  return { w, fired }
}

test('D1: an outside brief of six files is wide and saved aside', async () => {
  const brief = wideBrief(SIX, 'hello')
  const { w, fired } = await outside(brief)
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['brief.wide'] })
  expect(maybe(w.root, 1, 'issue.md')).toBeNull()
  expect(maybe(w.root, 1, 'brief.refused.md')).toBe(brief)
})

test('D2: an outside brief past its size limit is wide, naming it', async () => {
  const { w, fired } = await outside(wideBrief(SIX.slice(0, 5), 'hello', 'Estimate: ~1,300 lines'), 250)
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['brief.wide'] })
  expect(maybe(w.root, 1, 'refusal.md')).toContain("the brief estimates 1300 lines besides tests and generated files; past acme/widget's 250 it is more than one job, so answer with the split fence")
})

test('D3: an outside brief of five files at the limit is the issue', async () => {
  const brief = wideBrief(SIX.slice(0, 5), 'hello', 'Estimate: 250 lines')
  const { w, fired } = await outside(brief, 250)
  expect(fired).toMatchObject({ step: 1, outcome: 'pass' })
  expect(maybe(w.root, 1, 'issue.md')).toMatch(RAN)
  expect(unran(maybe(w.root, 1, 'issue.md') ?? '')).toBe(brief)
})

const RAN = /- expect: fails\n- base: `[0-9a-f]{40}`\n- exit: [1-9]\d*\n> /

const SPANNING = wideBrief(['kotlin/Main.kt (new)', '.github/workflows/k.yml (new)'], 'hello', 'x', 'harness/test/x.test.ts (new)')

test('D1: an outside brief splits into one part per language', () => {
  const out = world()
  expect(split(languages(plan(out.db, 1), SPANNING) ?? '')?.map((p) => [p.title, p.what, p.after])).toEqual([
    ['kotlin part of hello', "plan 1's kotlin files: kotlin/Main.kt, .github/workflows/k.yml", 'none'],
    ['typescript part of hello', "plan 1's typescript files: harness/test/x.test.ts", 'a'],
  ])
})

test('D2, D3: each language part files on asm/1 to its own builder', async () => {
  const out = world()
  approve(out.db, out.target)
  const log: string[] = []
  await briefed(out, 1, SPANNING, log)
  expect(log).toEqual([`send src ${maybe(out.root, 1, 'base.sha')?.trim() ?? ''}:refs/heads/asm/1`,
    'file caliperforge/caliperforge p1a: kotlin part of hello', 'file caliperforge/caliperforge p1b: typescript part of hello'])
  expect(plan(out.db, 1)).toMatchObject({ state: 'done' })
  expect(maybe(out.root, 1, 'issue.md')).toBeNull()
  const at = (n: number) => allParts(out.db).find((p) => p.parent === 1 && p.n === n)
  expect(at(1)?.body).toContain('After: #901')
  const a = at(0)?.plan ?? 0
  following(out.db, out.root, plan(out.db, a), 'a'.repeat(40), watched(log, out.root, a))
  const b = at(1)?.plan ?? 0
  record(out.db, a, [{ path: 'kotlin/Main.kt', is_new: true }, { path: '.github/workflows/k.yml', is_new: true }])
  record(out.db, b, [{ path: 'harness/test/x.test.ts', is_new: true }])
  expect([a, b].map((id) => builder(languageFor(out.db, plan(out.db, id), srcDir(out.root, id))))).toEqual(['kotlin_specialist', 'outside_specialist'])
})

test('D4: an outside brief in one language is not split', async () => {
  const out = world()
  approve(out.db, out.target)
  const brief = wideBrief(['kotlin/Main.kt (new)', '.github/workflows/k.yml (new)', 'docs/k.md (new)'], 'hello', 'x', 'kotlin/test/MainTest.kt (new)')
  const log: string[] = []
  await briefed(out, 1, brief, log)
  expect(maybe(out.root, 1, 'issue.md')).toMatch(RAN)
  expect(unran(maybe(out.root, 1, 'issue.md') ?? '')).toBe(brief)
  expect(log).toEqual([])
})

test('D5: an internal mixed brief is not split by language', async () => {
  const w = mine()
  const brief = wideBrief(['kotlin/Main.kt (new)', 'src/b.ts (new)'], 'let an internal plan run', 'x', 'harness/test/x.test.ts (new)')
  expect(languages(plan(w.db, ID), brief)).toBeNull()
  await briefed(w, ID, brief, [])
  expect(maybe(w.root, ID, 'issue.md')).toBe(brief)
  expect(allParts(w.db)).toEqual([])
})

function wideBrief(paths: string[], title = 'let an internal plan run', approach = 'x', tests = 'src/a.ts'): string {
  return [`# ${title}`, '', '**What:** a.', '**Why:** b.', '**When it ends:** c.', '',
    '## Approach', '', approach, '', '## Settled facts', '', '- none: every name the change uses is in this checkout', '',
    '## Reproduced', '', `- command: \`${paths.some((p) => p.startsWith('kotlin/')) ? './gradlew test' : 'npm run test'}\``, '- expect: fails', '',
    '## Cases', '', '- D1 one', '- D2 a call with no name is refused', '',
    '## Must not break', '', '- y', '', '## Files', '', ...paths.map((p) => `- ${p}`), '',
    '## Files to read', '', '- src/hello.ts — what it exports today', '',
    '## Who else reads what this changes', '', '- nobody else', '', '## Tests', '', `- ${tests} — the case`, '',
    '## Out of scope', '', '- z', '', '## Standing', '', ...STANDING, ''].join('\n')
}

const REPORTS = PARTS.replace('title: file the parts', 'title: caliperforge/reports: file the parts')

const creating = (log: string[], w: World): Wire => ({ ...watched(log, w.root, ID), create: (repo) => void log.push(`create ${repo}`) })

test('a prefixed part creates its repo once and is filed there', () => {
  const w = mine()
  const log: string[] = []
  const said: string[] = []
  const wire = { ...creating(log, w), comment: (...a: Parameters<Wire['comment']>) => void said.push(a[2]) }
  parted(w.db, w.root, plan(w.db, ID), split(REPORTS) ?? [], wire)
  parted(w.db, w.root, plan(w.db, ID), split(REPORTS) ?? [], wire)
  expect(log).toEqual(['create caliperforge/reports', 'file caliperforge/reports 34a: file the parts', 'file caliperforge/caliperforge 34b: queue them in order'])
  const [a, b] = allParts(w.db).filter((p) => p.parent === ID)
  expect(plan(w.db, a?.plan ?? 0).origin).toBe('https://github.com/caliperforge/reports/issues/901')
  expect(a?.body).toContain('Part a of 2 of caliperforge/caliperforge#34, split by the brief writer.')
  expect(b?.body).toContain('Part b of 2 of #34, split by the brief writer.\nAfter: caliperforge/reports#901\n')
  expect(afterOf(b?.body ?? '')).toEqual([])
  expect(said[0]).toContain('2 jobs, not one: caliperforge/reports#901, #902. caliperforge/reports#901 started; #902 waits on caliperforge/reports#901.')
})

test('a prefix outside caliperforge files nothing and waits', () => {
  const w = mine()
  const log: string[] = []
  const foreign = split(PARTS.replace('title: file the parts', 'title: acme/widget: file the parts')) ?? []
  expect(parted(w.db, w.root, plan(w.db, ID), foreign, creating(log, w))).toMatchObject({ outcome: 'needs_ceo', spans: ['split'] })
  expect(log).toEqual([])
  expect(allParts(w.db)).toEqual([])
  expect(maybe(w.root, ID, 'question.md')).toMatch(/^part "acme\/widget: file the parts" names acme\/widget, which is not a repo of ours\.[\s\S]*a\. acme\/widget: file the parts/)
  parted(w.db, w.root, plan(w.db, ID), split(PARTS.replace('title: file the parts', 'title: cli/gh.ts: file the parts')) ?? [], creating(log, w))
  expect(log[0]).toBe('file caliperforge/caliperforge 34a: cli/gh.ts: file the parts')
})

test("a prefixed part's checkout is its own repo", async () => {
  const w = mine()
  ours(w.root, TYPESCRIPT, true, 'caliperforge/reports')
  await briefed(w, ID, REPORTS, [], creating([], w))
  const a = partPlan(w, 0) ?? 0
  for (let lap = 0; lap < 2; lap++) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, a))
  expect(git(srcDir(w.root, a), ['remote', 'get-url', 'origin']).trim()).toBe(join(w.root, 'remotes/caliperforge/reports'))
})

test('parts carry the parent priority label', async () => {
  const w = mine()
  priority(w.db, ID, 0)
  const labels: string[][] = []
  const wire = (id: number) => {
    const inner = watched([], w.root, id)
    return { ...inner, file: (...a: Parameters<typeof inner.file>) => { labels.push(a[3]); return inner.file(...a) } }
  }
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire(ID))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, PARTS), undefined, undefined, wire(ID))
  expect(labels).toEqual([['lane:machine', 'P0'], ['lane:machine', 'P0']])
})
