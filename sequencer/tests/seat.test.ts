import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Packet } from '../../providers/kind.ts'
import { benchPacket, reviewManifest } from '../../runner/packet.ts'
import { seat } from '../../runner/rules.ts'
import { newestMode, runRows } from '../../store/events.ts'
import { runTokens } from '../../store/runs.ts'
import { at } from '../../templates/pr-path.ts'
import { mechanisms } from '../drift.ts'
import { blind, fireLanded, ran } from '../seat.ts'
import { staffing } from '../staffing.ts'
import { checkout, diffOf, put, srcDir } from '../workspace.ts'
import { built, CARRIED, PASS, plan, stub, world } from './world.ts'

async function fired(step: number, language: string | null = null): Promise<{ prompt: string; mode: unknown; root: string }> {
  const w = world()
  const seen: Packet[] = []
  await ran(w.db, w.root, plan(w.db, 1), at(step, language), stub(CARRIED, 0, PASS, (p) => seen.push(p)), 'the ask', false)
  return { prompt: seen[0]?.prompt ?? '', mode: newestMode(w.db), root: w.root }
}

test.each(['swift', 'kotlin', 'python', 'ruby', 'rust', 'go', 'php', 'lua', 'typescript', 'outside'])(
  'D2 D4 a step-2 %s build carries build.md, mode build', async (language) => {
    const { prompt, mode, root } = await fired(2, language)
    const own = readFileSync(join(root, 'seats', `${language}_specialist`, 'prompt.md'), 'utf8')
    const build = readFileSync(join(root, 'seats/modes/build.md'), 'utf8')
    expect(seat(root, `${language}_specialist`).prompt).toBe(own)
    expect(prompt).toContain(`${own}\n${build}`)
    expect(prompt.indexOf(build)).toBeLessThan(prompt.indexOf('\n# Issue\n'))
    expect(mode).toBe('build')
  })

test('a step-2 build names the removed-test line', async () => {
  const { prompt } = await fired(2, 'rust')
  const issue = prompt.indexOf('\n# Issue\n')
  for (const line of ["`- removed: <exact test title> | file: <path> | why: replaced by '<new title>'`", "`why: retired by brief line '<quote>'`"]) {
    expect(prompt.indexOf(line)).toBeGreaterThanOrEqual(0)
    expect(prompt.indexOf(line)).toBeLessThan(issue)
  }
})

test.each(['swift', 'kotlin', 'python', 'ruby', 'rust', 'go', 'php', 'lua', 'typescript', 'outside'])(
  'D3 a step-2 %s build holds Tight, Senior, then its prompt', async (language) => {
    const { prompt, root } = await fired(2, language)
    const where = (path: string): number => prompt.indexOf(readFileSync(join(root, path), 'utf8'))
    expect(where('rules/tight.md')).toBeGreaterThanOrEqual(0)
    expect(where('rules/tight.md')).toBeLessThan(where('rules/senior.md'))
    expect(where('rules/senior.md')).toBeLessThan(where(`seats/${language}_specialist/prompt.md`))
  })

test('D4 brief_writer and step-4 review packets hold no Senior', async () => {
  const brief = await fired(1)
  const review = await reviewed('swift')
  const tight = readFileSync(join(brief.root, 'rules/tight.md'), 'utf8')
  const senior = readFileSync(join(brief.root, 'rules/senior.md'), 'utf8')
  for (const { prompt } of [brief, review]) {
    expect(prompt).toContain(tight)
    expect(prompt).not.toContain(senior)
  }
})

const REVIEWING = [...new Set(staffing(join(import.meta.dirname, '../..')).flatMap((r) => r.mode === 'review' ? [r.seat] : []))]

test.each(REVIEWING)('D1 D4 %s leaves build framing to build.md', (name) => {
  const own = readFileSync(join(import.meta.dirname, '../../seats', name, 'prompt.md'), 'utf8')
  expect(own).not.toContain('You build')
  expect(own).not.toContain('- id: D1')
})

test.each([{ step: 1, seat: 'brief_writer' }])(
  'D3 $seat at step $step carries no mode', async (c) => {
    const { prompt, mode, root } = await fired(c.step)
    expect(prompt).not.toContain(readFileSync(join(root, 'seats/modes/build.md'), 'utf8'))
    expect(mode).toBeNull()
  })

test('D3 a step carrying mode ship records ship', async () => {
  const w = world()
  writeFileSync(join(w.root, 'seats/modes/ship.md'), 'ship\n')
  await ran(w.db, w.root, plan(w.db, 1), { ...at(2), mode: 'ship' }, stub(CARRIED), 'the ask', false)
  expect(newestMode(w.db)).toBe('ship')
})

test.each(['swift', 'kotlin', 'typescript'])('D1 at(4, %s) is the builder in review mode', (language) => {
  expect(at(4, language)).toMatchObject({ seat: `${language}_specialist`, runs: 'code_quality', mode: 'review' })
  expect(at(2, language).mode).toBe('build')
  expect(at(5, language).mode).toBeUndefined()
  expect(at(4, 'lua').mode).toBeUndefined()
})

async function reviewed(language: string, origin: string | null = null):
  Promise<{ prompt: string; root: string; seat: string | undefined; mode: unknown }> {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  built(w.root, 1, 'export const two = 2')
  put(w.root, 1, 'issue.md', '# hello\n\n- D1 add `hello()` in `src/hello.ts`\n')
  const row = { ...plan(w.db, 1), origin }
  await ran(w.db, w.root, row, at(2, language), stub(CARRIED), 'the ask', false)
  writeFileSync(runRows(w.db).at(-1)?.transcript_path ?? '', 'TRANSCRIPT_MARKER\n')
  put(w.root, 1, 'step-2.handback.md', 'HANDBACK_MARKER\n')
  const seen: Packet[] = []
  await fireLanded(w.db, w.root, row, at(4, language), stub(CARRIED, 0, PASS, (p) => seen.push(p)))
  return { prompt: seen[0]?.prompt ?? '', root: w.root, seat: runRows(w.db).at(-1)?.seat, mode: newestMode(w.db) }
}

test('D6 step 5 carries # Removed tests, step 4 does not', async () => {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  built(w.root, 1, 'export const two = 2')
  put(w.root, 1, 'issue.md', '# hello\n\n- D1 add `hello()` in `src/hello.ts`\n')
  const kept = "- removed: one | file: t/a.test.ts | why: retired by brief line 'drop one'"
  const handed = "- removed: two | file: t/a.test.ts | why: replaced by 'three'"
  put(w.root, 1, 'removed-tests.md', `${kept}\n- removed: four\n`)
  put(w.root, 1, 'step-2.handback.md', `HANDBACK_MARKER\n${handed}\n`)
  const row = { ...plan(w.db, 1), origin: 'https://github.com/caliperforge/cf/issues/1' }
  const prompt = async (step: number): Promise<string> => {
    const seen: Packet[] = []
    await fireLanded(w.db, w.root, row, at(step), stub(CARRIED, 0, PASS, (p) => seen.push(p)))
    return seen[0]?.prompt ?? ''
  }
  expect(await prompt(4)).not.toContain('# Removed tests')
  expect(await prompt(5)).toContain(`# Removed tests\n\n${kept}\n${handed}`)
})

test.each(['swift', 'kotlin'])('D2 D3 outside %s step 4 fires its seat in review', async (language) => {
  const r = await reviewed(language)
  const own = readFileSync(join(r.root, 'seats', `${language}_specialist`, 'prompt.md'), 'utf8')
  const review = readFileSync(join(r.root, 'seats/modes/review.md'), 'utf8')
  expect(r).toMatchObject({ seat: `${language}_specialist`, mode: 'review' })
  expect(r.prompt).toContain(`${own}\n${review}`)
  expect(r.prompt).not.toContain(readFileSync(join(r.root, 'reviews/code_quality/spec.md'), 'utf8'))
  expect(r.prompt).not.toMatch(/TRANSCRIPT_MARKER|HANDBACK_MARKER/)
})

test('D4 an internal plan keeps code_quality at step 4', async () => {
  const r = await reviewed('swift', 'https://github.com/caliperforge/cf/issues/1')
  expect(r).toMatchObject({ seat: 'code_quality', mode: 'review' })
})

test('D3 an outside typescript plan keeps code_quality at step 4', async () => {
  expect(await reviewed('typescript')).toMatchObject({ seat: 'code_quality', mode: 'review' })
})

test('D2 internal python steps 4 and 5 log mode review, staffed', async () => {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  built(w.root, 1, 'export const two = 2')
  writeFileSync(join(srcDir(w.root, 1), 'pyproject.toml'), '[project]\nname = "widget"\n')
  put(w.root, 1, 'issue.md', '# hello\n\n- D1 add `hello()` in `src/hello.ts`\n')
  const row = { ...plan(w.db, 1), origin: 'https://github.com/caliperforge/cf/issues/1' }
  for (const step of [4, 5]) await fireLanded(w.db, w.root, row, at(step, 'python'), stub(CARRIED))
  const modes = runTokens(w.db, 1).map((r) => r.mode)
  expect(runRows(w.db).map(({ seat, staffed }, i) => ({ seat, staffed, mode: modes[i] }))).toEqual([
    { seat: 'code_quality', staffed: 'python_specialist', mode: 'review' },
    { seat: 'senior_review', staffed: 'python_specialist', mode: 'review' },
  ])
})

test('a mostly-Rust diff staffs step 4 only by Rust', async () => {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  built(w.root, 1, 'export const two = 2')
  writeFileSync(join(srcDir(w.root, 1), 'src/lib.rs'), 'fn a() {}\n'.repeat(10))
  put(w.root, 1, 'issue.md', '# hello\n\n- D1 add `hello()` in `src/hello.ts`\n')
  const row = { ...plan(w.db, 1), origin: 'https://github.com/caliperforge/cf/issues/1' }
  for (const step of [at(4, 'rust'), at(5)]) await fireLanded(w.db, w.root, row, step, stub(CARRIED))
  expect(runRows(w.db).map((r) => r.staffed)).toEqual(['rust_specialist', 'typescript_specialist'])
})

function blinded(): { root: string; bench: ReturnType<typeof blind> } {
  const w = world()
  checkout(w.root, 1, 'acme/widget', 'widget-12-a1')
  built(w.root, 1, 'export const two = 2')
  put(w.root, 1, 'issue.md', 'ISSUE_MARKER\n')
  put(w.root, 1, 'rulings.md', 'RULINGS_MARKER\n')
  return { root: w.root, bench: blind(w.db, w.root, plan(w.db, 1)) }
}

test('D1 D2 a blind packet holds the diff and no issue or rulings', () => {
  const { root, bench } = blinded()
  const built = benchPacket(root, 'blind_review', bench, 't')
  if ('refusal' in built) throw new Error(built.refusal.path)
  expect(built.packet.cwd).toBe(srcDir(root, 1))
  expect(built.packet.prompt).toContain(diffOf(root, 1))
  expect(built.packet.prompt).not.toMatch(/ISSUE_MARKER|RULINGS_MARKER|^# Issue$|^# Rulings$/m)
})

test('D3 a blind bench carrying a verdict is refused', () => {
  const { root, bench } = blinded()
  expect(benchPacket(root, 'blind_review', { ...bench, verdict: 'v' }, 't')).toMatchObject({ refusal: { path: 'verdict' } })
})

test('D4 the blind_review manifest parses', () => {
  expect(reviewManifest(join(import.meta.dirname, '../..'), 'blind_review'))
    .toMatchObject({ gate: 'blind_review', step: 5, tools: ['Read'] })
})

test('the blind spec compares a new signer, adapter or client', () => {
  const spec = readFileSync(join(import.meta.dirname, '../../reviews/blind_review/spec.md'), 'utf8').replace(/\s+/g, ' ')
  expect(spec).toContain('compare the two file by file')
  expect(spec).toContain("names the sibling's file:line")
})

test('D5 each moded seat has its review-mode registry entry', () => {
  const entries = mechanisms(join(import.meta.dirname, '../..'))
  for (const name of REVIEWING) {
    const where = [`seat = '${name}' AND mode = 'review'`, `staffed = '${name}' AND mode = 'review'`]
    expect(entries.filter((e) => e.table === 'runs' && e.column === 'at' && where.includes(e.where ?? '') && e.gap === '7d')).toHaveLength(1)
  }
})
