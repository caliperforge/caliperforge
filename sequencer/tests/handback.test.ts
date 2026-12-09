import { copyFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { gate } from '../../providers/claude-agent-sdk/index.ts'
import { FOREGROUND, type Packet, type Provider } from '../../providers/kind.ts'
import { real } from '../../runner/index.ts'
import { seat } from '../../runner/rules.ts'
import { digestOf } from '../../store/approvals.ts'
import { newestMode, runRows } from '../../store/events.ts'
import { holdOf, retried } from '../../store/holds.ts'
import { back } from '../../store/plans.ts'
import { refusedOf } from '../../store/record.ts'
import { refusalsOf } from '../../store/refusals.ts'
import { lastTranscript } from '../../store/runs.ts'
import { verdictRows } from '../../store/verdict.ts'
import { at } from '../../templates/pr-path.ts'
import { tick } from '../index.ts'
import { handedBack } from '../rails.ts'
import { refusalText } from '../refusal.ts'
import { diffOf, get, maybe, planDir, put, recut, srcDir } from '../workspace.ts'
import { approve, built, CARRIED, plan, stub, watched, world, type World } from './world.ts'

const UNPOINTED = 'built\n\n---\ndone:\n  - id: D1\n    status: done\n    pointer:\n---\n'
const REFENCED = `built\n\n${CARRIED.slice(CARRIED.indexOf('---\n'))}`

const MOVED = join(import.meta.dirname, '../../store/fixtures/unfinished.transcript.jsonl')

/** The builder answers its n-th fire, a hand-back repair or fence re-ask included, with `texts[n]`, running `edit(n, packet)` after the stub's fire; every other seat answers as `stub` does. */
function answers(texts: string[], edit: (n: number, packet: Packet) => void = () => undefined): Provider {
  const inner = stub(CARRIED)
  let n = 0
  return {
    ...inner,
    fire: async (packet) => {
      if (!packet.tools.includes('Write') && !packet.prompt.includes('# Your hand-back')) return inner.fire(packet)
      const fired = await inner.fire(packet)
      edit(n, packet)
      const text = texts[n] ?? CARRIED
      n += 1
      return { ...fired, text }
    },
  }
}

async function atBuild(seen?: (packet: Packet) => void): Promise<World> {
  const w = world()
  approve(w.db, w.target)
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED, 0, undefined, seen))
  return w
}

const builderRuns = (w: World): number => runRows(w.db).filter((r) => r.plan === 1 && r.step === 2).length

test('D1 a fenceless hand-back is asked once; the audit passes', async () => {
  const w = await atBuild()
  const diffs: string[] = []
  const asked: Packet[] = []
  const fired = (await tick(w.db, w.root, answers(['built', CARRIED], (n, packet) => {
    if (n === 0) { built(w.root, 1, 'export const more = 1'); copyFileSync(MOVED, packet.transcript) }
    if (n === 1) { diffs.push(diffOf(w.root, 1)); asked.push(packet) }
  })))[0]
  diffs.push(diffOf(w.root, 1))
  expect(fired).toMatchObject({ step: 2, outcome: 'pass' })
  expect(builderRuns(w)).toBe(2)
  expect(get(w.root, 1, 'step-2.handback.md')).toBe(REFENCED)
  expect(diffs[0]).toBe(diffs[1])
  expect(asked[0]?.tools).toEqual([])
  expect(asked[0]?.prompt).toContain('- D2 a call with no name is refused')
  expect(asked[0]?.prompt).toContain('+export const more = 1')
  expect(asked[0]?.prompt).toMatch(/`npm test`\n\n````\n[^`]*moved to the background/)
  await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1))
  expect(verdictRows(w.db, 1).find((v) => v.rail_id === 'completion-audit')?.outcome).toBe('pass')
})

test('D1 unparsable YAML is re-asked; the answer\'s fence is kept', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, answers(['built\n\n---\ndone: [\n---\n', CARRIED]))
  expect(builderRuns(w)).toBe(2)
  expect(get(w.root, 1, 'step-2.handback.md')).toBe(REFENCED)
})

test('D2 a re-ask answer that edits the tree is refused', async () => {
  const w = await atBuild()
  const fired = (await tick(w.db, w.root, answers(['built', CARRIED], (n) => { if (n === 1) built(w.root, 1, 'export const more = 1') })))[0]
  expect(fired).toMatchObject({ step: 2, outcome: 'refuse', spans: ['step-2.handback.md'] })
})

/** The builder hands back UNPOINTED from a transcript whose test run was moved to the background. */
function unfinishedBuild(): Provider {
  const inner = stub(UNPOINTED)
  return {
    ...inner,
    fire: async (packet) => {
      const fired = await inner.fire(packet)
      if (packet.tools.includes('Write')) copyFileSync(MOVED, packet.transcript)
      return fired
    },
  }
}

const refusalNote = (w: World): string => get(w.root, 1, 'refusal.md').split('\n')[2] ?? ''

test('D1 an unfinished test run refuses at step 3, command first', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, unfinishedBuild())
  expect((await tick(w.db, w.root, stub(UNPOINTED)))[0]).toMatchObject({ step: 3, outcome: 'refuse' })
  expect(refusalNote(w)).toMatch(/^the builder's test run did not finish: npm test; completion-audit: /)
})

test('D2 no moved-to-background result is refused as today', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, stub(UNPOINTED))
  expect((await tick(w.db, w.root, stub(UNPOINTED)))[0]).toMatchObject({ step: 3, outcome: 'refuse' })
  expect(refusalNote(w)).toMatch(/^completion-audit: /)
  expect(maybe(w.root, 1, 'step-2.unfinished.md')).toBeNull()
})

const EMPTY = /changed no file and handed back no fence; a file the ask removes goes under `## Deleted`/

test('D1 an empty diff with no fence is refused at step 2', async () => {
  const w = await atBuild()
  const fired = (await tick(w.db, w.root, answers(['', ''])))[0]
  expect(fired).toMatchObject({ step: 2, outcome: 'refuse', spans: ['step-2.handback.md'] })
  expect(fired?.note).toMatch(EMPTY)
  expect(plan(w.db, 1).step).toBe(2)
})

test('D2 a second empty build stops for a person with the note', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, answers(['', '']))
  const fired = (await tick(w.db, w.root, answers(['', ''])))[0]
  expect(plan(w.db, 1).state).toBe('blocked_on_ceo')
  expect(fired?.note).toMatch(EMPTY)
})

test('D3 a fenceless hand-back that changed a file passes step 2', async () => {
  const w = await atBuild()
  const fired = (await tick(w.db, w.root, answers(['built', 'built'], (n) => { if (n === 0) built(w.root, 1, 'export const more = 1') })))[0]
  expect(fired).toMatchObject({ step: 2, outcome: 'pass' })
})

test('D1 a fenceless hand-back deleting a listed file passes', async () => {
  const w = await atBuild()
  const text = 'built\n\n## Deleted\n\n- src/hello.ts\n'
  const fired = (await tick(w.db, w.root, answers([text, text])))[0]
  expect(fired).toMatchObject({ step: 2, outcome: 'pass' })
  expect(existsSync(join(srcDir(w.root, 1), 'src/hello.ts'))).toBe(false)
  expect(diffOf(w.root, 1)).toContain('deleted file')
})

test('D1 a hand-back setting 100755 on a listed file passes', async () => {
  const w = await atBuild()
  const text = 'built\n\n## Modes\n\n- 100755 src/hello.ts\n'
  const fired = (await tick(w.db, w.root, answers([text, text])))[0]
  expect(fired).toMatchObject({ step: 2, outcome: 'pass' })
  expect(statSync(join(srcDir(w.root, 1), 'src/hello.ts')).mode & 0o111).not.toBe(0)
  expect(diffOf(w.root, 1)).toContain('new mode 100755')
})

test.each([
  ['- 100777 src/hello.ts', '- 100777 src/hello.ts'],
  ['- 100755 src/never-was.ts', 'src/never-was.ts'],
])('D2 %s refuses at step 2, mode unchanged', async (row, span) => {
  const w = await atBuild()
  const text = `built\n\n## Modes\n\n${row}\n`
  const fired = (await tick(w.db, w.root, answers([text, text])))[0]
  expect(fired).toMatchObject({ step: 2, outcome: 'refuse', spans: [span] })
  expect(statSync(join(srcDir(w.root, 1), 'src/hello.ts')).mode & 0o111).toBe(0)
})

const NOT_DONE = 'Not done: this round only allowed changes to kotlin-ci.yml:23'

test('D4 a Not done hand-back stops for the director at step 3', async () => {
  const w = await atBuild()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(`${NOT_DONE}\n\n${CARRIED}`))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(holdOf(w.db, 1)?.held_why).toMatch(/^completion-audit: Not done: /)
  expect(refusedOf(w.db, 1)[0]?.message).toBe(NOT_DONE)
})

const BRIEF_WRONG = CARRIED.replaceAll('status: done\n    pointer: src/hello.ts:1', 'status: brief-wrong\n    why: the ask names a file that is not there')

test('D4 a brief-wrong hand-back stops for the director', async () => {
  const w = await atBuild()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(BRIEF_WRONG))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(holdOf(w.db, 1)?.held_why).toMatch(/^completion-audit: brief-wrong: /)
})

const CANNOT = CARRIED.replace('id: D2\n    status: done', 'id: D2\n    status: cannot-be-done')

test('a cannot-be-done hand-back stops for the director', async () => {
  const w = await atBuild()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CANNOT))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(holdOf(w.db, 1)?.held_why).toMatch(/^completion-audit: cannot-be-done: /)
})

test('a cannot-be-done row a director ruling accepts runs on', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, stub(CANNOT))
  put(w.root, 1, 'issue.md', `${get(w.root, 1, 'issue.md')}\n## Answer from the director (2026-11-08)\n\nD2 is accepted as checked post-merge.\n`)
  await tick(w.db, w.root, stub(CANNOT), undefined, undefined, watched([], w.root, 1))
  expect(verdictRows(w.db, 1).find((v) => v.rail_id === 'completion-audit')?.outcome).toBe('pass')
  expect(plan(w.db, 1).state).not.toBe('blocked_on_ceo')
})

test('D5 an unmoved diff after a new ruling stops at step 3', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, stub(UNPOINTED))
  expect((await tick(w.db, w.root, stub(UNPOINTED)))[0]).toMatchObject({ step: 3, outcome: 'refuse' })
  put(w.root, 1, 'rulings.md', 'use bye()\n')
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(UNPOINTED))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(holdOf(w.db, 1)?.held_why).toMatch(/^completion-audit: rulings.md/)
})

test('D1 a new ruling with a new hand-back runs the rails', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, stub(UNPOINTED))
  expect((await tick(w.db, w.root, stub(UNPOINTED)))[0]).toMatchObject({ step: 3, outcome: 'refuse' })
  put(w.root, 1, 'rulings.md', 'use bye()\n')
  await tick(w.db, w.root, answers([CARRIED]))
  const lap = (await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1)))[0]
  expect(lap?.note).not.toMatch(/rulings.md changed/)
  expect(plan(w.db, 1).state).not.toBe('blocked_on_ceo')
  expect(holdOf(w.db, 1)?.held_why ?? '').not.toMatch(/rulings.md/)
})

const STANDS = '**Ruling (COO, 2026-10-20):** park on #1394; it comes back to step 3 with this tree.\nDiff stands.\n'

/** Refuses one lap, puts `rulings`, then builds again, running `edit` on the root first. */
async function ruled(rulings: string, edit: (root: string) => void = () => undefined): Promise<World> {
  const w = await atBuild()
  await tick(w.db, w.root, stub(UNPOINTED))
  expect((await tick(w.db, w.root, stub(UNPOINTED)))[0]).toMatchObject({ step: 3, outcome: 'refuse' })
  put(w.root, 1, 'rulings.md', rulings)
  await tick(w.db, w.root, answers([UNPOINTED], () => { edit(w.root) }))
  return w
}

test('D1 a Diff stands. ruling on the same diff runs the rails', async () => {
  const w = await ruled(STANDS)
  const lap = (await tick(w.db, w.root, stub(UNPOINTED)))[0]
  expect(lap).toMatchObject({ step: 3 })
  expect(lap?.note).not.toMatch(/rulings.md changed/)
  expect(holdOf(w.db, 1)?.held_why ?? '').not.toMatch(/^completion-audit: rulings.md/)
})

test('an inline Diff stands. ruling on the same diff runs rails', async () => {
  const w = await ruled('**Ruling (COO, 2026-11-15):** Diff stands. Back to step 3 when #1 lands.\n')
  const lap = (await tick(w.db, w.root, stub(UNPOINTED)))[0]
  expect(lap).toMatchObject({ step: 3 })
  expect(lap?.note).not.toMatch(/rulings.md changed/)
})

test('a ruling quoting Diff stands. mid-sentence still holds', async () => {
  const w = await ruled('**Ruling (COO, 2026-11-15):** the note "Diff stands." is not enough; use bye()\n')
  await tick(w.db, w.root, stub(UNPOINTED))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(holdOf(w.db, 1)?.held_why).toMatch(/^completion-audit: rulings.md/)
})

test('D3 a new ruling with a moved tree runs the rails', async () => {
  const w = await ruled('use bye()\n', (root) => { built(root, 1, 'export const more = 1') })
  const lap = (await tick(w.db, w.root, stub(UNPOINTED)))[0]
  expect(lap).toMatchObject({ step: 3 })
  expect(lap?.note).not.toMatch(/rulings.md changed/)
})

test('D4 an older Diff stands. does not clear a newer ruling', async () => {
  const w = await ruled(`${STANDS}**Ruling (COO, 2026-10-21):** use bye()\n`)
  await tick(w.db, w.root, stub(UNPOINTED))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(holdOf(w.db, 1)?.held_why).toMatch(/^completion-audit: rulings.md/)
})

const refusal = (note: string): string => refusalText(at(3), { outcome: 'refuse', spans: ['text:1 identifier.unresolved'], note })
const IDENTIFIERS = 'identifiers: 1 identifier(s) name no source in the tree: src/gone.ts:3'
const AUDIT = 'completion-audit: D2 expected by the ticket, absent from the handback or carried with no pointer'
const REPAIRED = CARRIED.replace('built', 'repaired')

/** A built plan sent back to step 2 by a refusal with `note`; `seen` holds every packet the next tick fires. */
async function sentBack(note: string, edit: (w: World) => void = () => undefined): Promise<{ w: World; seen: Packet[]; before: string }> {
  const w = await atBuild()
  await tick(w.db, w.root, answers([CARRIED], () => { built(w.root, 1, 'export const more = 1') }))
  put(w.root, 1, 'refusal.md', refusal(note))
  back(w.db, plan(w.db, 1), 2, false, note)
  edit(w)
  const before = digestOf(diffOf(w.root, 1))
  const seen: Packet[] = []
  await tick(w.db, w.root, stub(REPAIRED, 0, undefined, (p) => seen.push(p)))
  return { w, seen, before }
}

test('D1 D3 D4 an identifiers refusal repairs the hand-back alone', async () => {
  const { w, seen, before } = await sentBack(IDENTIFIERS)
  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ tools: [], effort: 'low', model: seat(w.root, 'typescript_specialist').manifest.model })
  expect(seen[0]?.refuse('src/hello.ts')).not.toBeNull()
  expect(seen[0]?.refuse(join(planDir(w.root, 1), 'step-2.handback.md'))).toBeNull()
  expect(newestMode(w.db)).toBe('handback')
  expect(get(w.root, 1, 'step-2.handback.md')).toBe(REPAIRED)
  expect(digestOf(diffOf(w.root, 1))).toBe(before)
  expect(plan(w.db, 1).step).toBe(3)
  expect((await tick(w.db, w.root, stub(REPAIRED), undefined, undefined, watched([], w.root, 1)))[0]?.step).toBe(3)
  expect(get(w.root, 1, 'step-3.judged').split('\n')[0]).toBe(before)
})

test('the hand-back repair sees the cases, diff and test runs', async () => {
  const { seen } = await sentBack('completion-audit: cannot-be-done: D1, D2', (w) => { copyFileSync(MOVED, lastTranscript(w.db, 1, 2)) })
  expect(seen).toHaveLength(1)
  expect(seen[0]?.tools).toEqual([])
  expect(seen[0]?.prompt).toContain('# Cases\n\n- D1 add')
  expect(seen[0]?.prompt).toContain('- D2 a call with no name is refused')
  expect(seen[0]?.prompt).toContain('+export const more = 1')
  expect(seen[0]?.prompt).toMatch(/# Your test runs\n\n[\s\S]*`npm test`\n\n````\n[^`]*moved to the background/)
})

test('a language seat gets the foreground and a scratch TMPDIR', async () => {
  const briefs: Packet[] = []
  await atBuild((p) => { if (p.seat === 'brief_writer') briefs.push(p) })
  const { w, seen } = await sentBack('npm run test exit 1')
  const builder = seen.find((p) => p.tools.includes('Write'))
  if (builder === undefined) throw new Error('no builder packet')
  const tmp = real(join(planDir(w.root, 1), 'scratch'))
  const timer = join(tmp, 'timer.go')
  expect(builder.env).toEqual({ ...FOREGROUND, TMPDIR: tmp })
  expect(statSync(tmp).isDirectory()).toBe(true)
  expect(builder.refuse(timer)).toBeNull()
  expect(gate(builder, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: timer }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd: builder.cwd }))
    .toEqual({ continue: true })
  for (const path of ['/tmp/x.go', join(planDir(w.root, 1), 'other.md')]) expect(builder.refuse(path)).toMatchObject({ origin_ref: 'seat.write_paths' })
  expect(builder.prompt).toContain(`$TMPDIR is ${tmp}`)
  expect(briefs).not.toEqual([])
  expect(briefs.map((p) => p.env)).toEqual(briefs.map(() => undefined))
  for (const p of briefs) {
    expect(p.refuse(timer)).not.toBeNull()
    expect(p.reads ?? []).not.toContain(tmp)
    expect(p.prompt).not.toContain('$TMPDIR')
  }
})

test.each([IDENTIFIERS, AUDIT])('D2 %s is the hand-back\'s alone', (note) => {
  expect(handedBack(refusal(note))).toBe(true)
})

test.each([
  'tight: a comment restates its line',
  'authority: src/other.ts is outside the files',
  'npm run test exit 1',
  'completion-audit: F1 open from the last review refuse, with no fixed: or disputed: row under ## Findings answered',
  `the builder's test run did not finish: npm test; ${AUDIT}`,
])('D2 %s fires the builder', async (note) => {
  expect(handedBack(refusal(note))).toBe(false)
  const { seen } = await sentBack(note)
  expect(seen.some((p) => p.tools.includes('Write'))).toBe(true)
})

test('D5 a hand-back refusal on a recut checkout fires the builder', async () => {
  const { seen } = await sentBack(IDENTIFIERS, (w) => { recut(w.root, 1) })
  expect(seen.some((p) => p.tools.includes('Write'))).toBe(true)
})

test('F1 a stop the director sends round fires the builder', async () => {
  const w = await atBuild()
  await tick(w.db, w.root, stub(UNPOINTED))
  await tick(w.db, w.root, stub(UNPOINTED))
  put(w.root, 1, 'rulings.md', 'use bye()\n')
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(UNPOINTED))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(handedBack(get(w.root, 1, 'refusal.md'))).toBe(true)
  retried(w.db, 1, 'director')
  const seen: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => seen.push(p)))
  expect(seen.some((p) => p.tools.includes('Write'))).toBe(true)
  expect(newestMode(w.db)).not.toBe('handback')
})

test('a Not done stop the director sends round fires the builder', async () => {
  const w = await atBuild()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(`${NOT_DONE}\n\n${CARRIED}`))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(refusalsOf(w.db, 1)).toBe(0)
  expect(handedBack(get(w.root, 1, 'refusal.md'))).toBe(true)
  retried(w.db, 1, 'director')
  const seen: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => seen.push(p)))
  expect(seen.some((p) => p.tools.includes('Write'))).toBe(true)
  expect(newestMode(w.db)).not.toBe('handback')
})

test('D3 a hand-back whose fence parses fires the builder once', async () => {
  for (const text of [CARRIED, UNPOINTED]) {
    const w = await atBuild()
    await tick(w.db, w.root, stub(text))
    expect(builderRuns(w)).toBe(1)
  }
})
