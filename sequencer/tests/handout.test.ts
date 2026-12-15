import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Packet, Provider } from '../../providers/kind.ts'
import { pointed, STANDING } from '../brief.ts'
import { handout, long, WHOLE } from '../handout.ts'
import { tick } from '../index.ts'
import { planById } from '../../store/plans.ts'
import { rule } from '../rule.ts'
import { fitted, PROMPT } from '../prompt.ts'
import { stopped } from '../seat.ts'
import { runRows } from '../../store/events.ts'
import { maybe, put, ruled } from '../workspace.ts'
import { HANDOUT } from './bases.ts'
import { approve, CARRIED, PASS, stub, watched, world, type World } from './world.ts'

const BRIEF = ['# hello', '',
  '**What:** add `hello()`.', '**Why:** the ask asks for it.', '**When it ends:** it is exported.', '',
  '## Approach', '', 'Write it in `src/hello.ts`.', '',
  '## Settled facts', '', '- none: every name the change uses is in this checkout', '',
  '## Reproduced', '', '- command: `npm run test`', '- expect: fails', '',
  '## Cases', '', '- D1 add `hello()` in `src/hello.ts`', '- D2 a call with no name is refused', '',
  '## Must not break', '', '- the exports already in the file', '',
  '## Files', '', '- `src/hello.ts`, `src/bye.ts:1`', '',
  '## Files to read', '', '- src/hello.ts — what it exports today', '',
  '## Who else reads what this changes', '', '- nobody else: the ask names these files', '',
  '## Tests', '', '- src/hello.ts — a call with no name is refused', '',
  '## Out of scope', '', '- everything the ask does not name', '',
  '## Standing', '', ...STANDING, ''].join('\n')

const LONG = ['function a(): number {', '  return 1', '}', '',
  ...[...Array(WHOLE).keys()].map((i) => `const filler${String(i)} = ${String(i)}`), '',
  'function b(): number {', '  return 2', '}', ''].join('\n')

const B = WHOLE + 6

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-handout-'))
  for (const [path, body] of Object.entries(files)) writeFileSync(join(dir, path), body)
  return dir
}

const RETURN = '---\nmove: return\nwhy: the builder reverts it\n---\n'

function briefed(): World {
  const w = world('warm', undefined, HANDOUT)
  approve(w.db, w.target)
  return w
}

/** A fence refusal stops for the director; this one sends it back to the builder. */
function returning(): World {
  const w = briefed()
  w.db.exec(`INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at)
    VALUES ('director.apply', '1', 'ceo', 'ruling', 't', '2026-09-28')`)
  return w
}

/** The builder's packets, in order; `write` is what each build leaves in the checkout. */
function builds(packets: Packet[], write?: (cwd: string) => void, review = PASS): Provider {
  return stub(CARRIED, 0, review, (p) => {
    if (!p.tools.includes('Write')) return
    packets.push(p)
    write?.(p.cwd)
  }, BRIEF)
}

test('short whole, long by named block, unnamed long by length', () => {
  const src = tree({ 'long.ts': LONG, 'short.ts': 'export const short = 1\n' })
  expect(handout(src, [{ path: 'short.ts', line: null }])).toContain('## short.ts\n\n````\nexport const short = 1')

  const block = handout(src, [{ path: 'long.ts', line: B }, { path: 'long.ts', line: B + 1 }])
  expect(block).toContain(`## long.ts:${String(B)}-${String(B + 2)}`)
  expect(block).toContain('function b(): number {\n  return 2\n}')
  expect(block).not.toContain('function a')

  const unnamed = handout(src, [{ path: 'long.ts', line: null }])
  expect(unnamed).toContain(`${String(LONG.split('\n').length)} lines and no line named`)
  expect(unnamed).not.toContain('filler1 =')
})

test('a file or named block over INLINE is handed as its size', () => {
  const wide = Array<string>(10).fill(`  ${'x'.repeat(7000)}`).join('\n')
  const src = tree({ 'short.ts': `${wide}\n`, 'long.ts': `${LONG}function c(): void {\n${wide}\n}\n` })
  const short = handout(src, [{ path: 'short.ts', line: null }])
  expect(short).toContain('## short.ts\n\n11 lines, 70030 bytes: open the part you need.')
  const block = handout(src, [{ path: 'long.ts', line: B + 5 }])
  expect(block).toContain('## long.ts\n\n12 lines, 70052 bytes: open the part you need.')
  expect(`${short}${block}`).not.toContain('xxx')
})

test('a prompt over PROMPT is refused before it fires', async () => {
  const w = briefed()
  put(w.root, 1, 'rulings.md', 'x'.repeat(PROMPT))
  const packets: Packet[] = []
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, builds(packets))
  expect(packets).toEqual([])
  expect(runRows(w.db).filter((r) => r.step === 2)).toEqual([])
  expect(maybe(w.root, 1, 'refusal.md')).toMatch(/^\s+- prompt\.too_long: map \d+ bytes, rules \d+ bytes, issue \d+ bytes$/m)
})

test('a file the checkout does not hold is handed nothing', () => {
  expect(handout(tree({}), [{ path: 'gone.ts', line: null }])).toBe('')
})

test('D1 D3 a folder such as a gitlink is handed nothing', () => {
  const src = tree({ 'a.ts': 'export const a = 1\n' })
  mkdirSync(join(src, 'lib/forge-std'), { recursive: true })
  expect(handout(src, [{ path: 'lib/forge-std', line: null }])).toBe('')
  expect(handout(src, [{ path: 'lib/forge-std', line: null }, { path: 'a.ts', line: null }]))
    .toBe('# The files\n\nThe files this build needs, as your checkout holds them now.\n\n## a.ts\n\n````\nexport const a = 1\n\n````')
})

test('D1 D2 long lists text files past WHOLE lines, else nothing', () => {
  const lines = (n: number): string => Array<string>(n).fill('x').join('\n')
  const src = tree({ 'over.ts': lines(WHOLE + 1), 'at.ts': lines(WHOLE), 'bin.dat': `\0${lines(WHOLE + 1)}` })
  for (const dir of ['fixtures', 'node_modules']) {
    mkdirSync(join(src, dir))
    writeFileSync(join(src, dir, 'big.ts'), lines(WHOLE + 1))
  }
  expect(long(src)).toBe('\n\n# Files over 300 lines\n\nA `## Files` row on one of these names the block it changes as `path:start-end`.\n\n- over.ts — 301 lines')
  expect(long(tree({ 'at.ts': lines(WHOLE) }))).toBe('')
})

test('the brief points a file at its line', () => {
  expect(pointed(BRIEF)).toEqual([{ path: 'src/bye.ts', line: 1 }])
})

test('a build is handed the files its brief lists', async () => {
  const w = briefed()
  const packets: Packet[] = []
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, builds(packets))
  expect(packets[0]?.prompt).toContain('## src/hello.ts\n')
  expect(packets[0]?.prompt).toContain('export const hello')
  expect(packets[0]?.prompt).toContain('export const bye')
})

test('a build packet opens with the map of the checkout', async () => {
  const w = briefed()
  const packets: Packet[] = []
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, builds(packets))
  expect(packets[0]?.prompt).toMatch(/^# MAP\.md — written by `cf map`\n/)
})

test('a rebuild gets its refusal, its diff and only their files', async () => {
  const w = returning()
  const packets: Packet[] = []
  const provider = builds(packets, (cwd) => { writeFileSync(join(cwd, 'src/extra.ts'), 'export const extra = 1\n') }, RETURN)
  for (let at = 0; at < 5 && packets.length < 2; at += 1) await tick(w.db, w.root, provider)
  const again = packets[1]?.prompt ?? ''
  expect(again).toContain('# Refused — rebuild only these spans')
  expect(again).toContain('+++ b/src/extra.ts')
  expect(again).toContain('## src/extra.ts\n')
  expect(again).not.toContain('export const bye')
})

test('D1 a later ruling in ask.md reaches the next builder', async () => {
  const w = returning()
  const packets: Packet[] = []
  const provider = builds(packets, (cwd) => {
    writeFileSync(join(cwd, 'src/extra.ts'), 'export const extra = 1\n')
    appendFileSync(join(cwd, '..', 'ask.md'), '## Ruling\n\nuse bye()\n')
  }, RETURN)
  for (let at = 0; at < 5 && packets.length < 2; at += 1) await tick(w.db, w.root, provider)
  expect(packets[1]?.prompt).toContain('# What the ask holds beyond this brief\n\n## Ruling\n\nuse bye()')
  expect(packets[0]?.prompt).not.toContain('use bye()')
})

test('D2 a fixer answer in issue.md reaches the next builder', async () => {
  const w = returning()
  const packets: Packet[] = []
  const provider = builds(packets, (cwd) => { writeFileSync(join(cwd, 'src/extra.ts'), 'export const extra = 1\n') }, RETURN)
  for (let at = 0; at < 5 && packets.length < 1; at += 1) await tick(w.db, w.root, provider)
  expect(rule(w.db, w.root, planById(w.db, 1), 'fixer', 'use bye()')).toBe('issue.md')
  for (let at = 0; at < 5 && packets.length < 2; at += 1) await tick(w.db, w.root, provider)
  expect(packets[1]?.prompt).toMatch(/## Answer from the fixer \(\d{4}-\d{2}-\d{2}\)\n\nuse bye\(\)\n\n## Standing/)
  expect(packets[0]?.prompt).not.toContain('use bye()')
})

test('D1 rulings.md reaches the builder right after the brief', async () => {
  const w = briefed()
  put(w.root, 1, 'rulings.md', 'use bye()\n')
  const packets: Packet[] = []
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, builds(packets))
  expect(maybe(w.root, 1, 'issue.md')).toMatch(/- expect: fails\n- base: `[0-9a-f]{40}`\n- exit: [1-9]\d*\n/)
  expect(packets[0]?.prompt).toContain(`${maybe(w.root, 1, 'issue.md') ?? ''}\n\n# Rulings\n\nuse bye()`)
})

/** Every packet of a plan walked through senior review, with `rulings` as its `rulings.md` when given. */
async function walked(rulings?: string): Promise<Packet[]> {
  const w = world()
  approve(w.db, w.target)
  if (rulings !== undefined) put(w.root, 1, 'rulings.md', rulings)
  const packets: Packet[] = []
  const wire = watched([], w.root, 1)
  for (let at = 0; at < 6; at += 1) await tick(w.db, w.root, stub(CARRIED, 0, PASS, (p) => packets.push(p)), undefined, undefined, wire)
  return packets
}

test('D1 reviewers get rulings.md between # Issue and # Diff', async () => {
  const packets = await walked('use bye()\n')
  for (const seat of ['# code_quality', '# senior_review']) {
    const prompt = packets.find((p) => !p.tools.includes('Write') && p.prompt.includes(seat))?.prompt ?? ''
    expect(prompt.split('\n# Issue\n')[1]?.split('\n# Diff\n')[0]).toContain('\n\n# Rulings\n\nuse bye()')
  }
})

test('D5 a missing or blank rulings.md adds no # Rulings', async () => {
  for (const rulings of [undefined, ' \n']) {
    const packets = await walked(rulings)
    expect(packets.filter((p) => p.prompt.includes('# senior_review'))).toHaveLength(1)
    expect(packets.filter((p) => p.prompt.includes('\n# Rulings\n'))).toEqual([])
  }
})

test('D2 D3 ruled: tail past the copy, whole if moved, else none', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-ruled-'))
  put(root, 1, 'ask.md', '# ask\n')
  expect(ruled(root, 1)).toBeNull()
  put(root, 1, 'ask.briefed.md', '# ask\n')
  expect(ruled(root, 1)).toBeNull()
  put(root, 1, 'ask.md', '# ask\nruling\n')
  expect(ruled(root, 1)).toBe('ruling\n')
  put(root, 1, 'ask.md', '# moved\nruling\n')
  expect(ruled(root, 1)).toBe('# moved\nruling\n')
})

/** The second build's prompt, after a first build that wrote with `write` and was stopped at the wall. */
async function resumedAfter(write: (cwd: string) => void): Promise<string> {
  const w = briefed()
  const packets: Packet[] = []
  let fired = 0
  const inner = builds(packets, write)
  const provider: Provider = {
    ...inner,
    fire: async (packet) => {
      const out = await inner.fire(packet)
      if (!packet.tools.includes('Write')) return out
      fired += 1
      return fired === 1 ? { ...out, ended: 'stopped', exit: 1, stop_reason: 'ruling:run.token_wall stopped the run' } : out
    },
  }
  for (let at = 0; at < 5 && packets.length < 2; at += 1) await tick(w.db, w.root, provider)
  return packets[1]?.prompt ?? ''
}

test('a stopped build resumes: diff kept, files not re-handed', async () => {
  const again = await resumedAfter((cwd) => { writeFileSync(join(cwd, 'src/hello.ts'), 'export const hello = (): string => "hey"\n') })
  expect(again).toContain('# Your last fire stopped before it finished')
  expect(again).toContain('Not written yet: `src/bye.ts`')
  expect(again).toContain('+++ b/src/hello.ts')
  expect(again).not.toContain('# Refused — rebuild only these spans')
  expect(again).not.toContain('## src/hello.ts\n')
  expect(again).toContain('export const bye')
})

test('D4 D5 a resume summarises a file over INLINE', async () => {
  const rows = [...Array(4000).keys()].map((i) => `row ${String(i)} ${'x'.repeat(20)}`)
  const again = await resumedAfter((cwd) => { writeFileSync(join(cwd, 'src/data.json'), `${rows.join('\n')}\n`) })
  expect(again).toContain('# Your last fire stopped before it finished')
  expect(again).toMatch(/^# src\/data\.json not inlined: \d+ bytes, \+400[01] -0 lines, sha256 [0-9a-f]{64}; read it in the checkout$/m)
  expect(rows.filter((row) => again.includes(`+${row}`))).toEqual([])
})

test('D3 a resume past PROMPT summarises files to fit', async () => {
  const body = `${Array<string>(600).fill('x'.repeat(99)).join('\n')}\n`
  const again = await resumedAfter((cwd) => {
    for (let i = 0; i < 8; i += 1) writeFileSync(join(cwd, `src/f${String(i)}.ts`), body)
  })
  expect(again).toContain('# Your last fire stopped before it finished')
  expect(again).toMatch(/^# src\/f\d\.ts not inlined: /m)
  expect(Buffer.byteLength(again, 'utf8')).toBeLessThanOrEqual(PROMPT)
})

test('D1 a rebuild past PROMPT summarises files to fit', async () => {
  const w = returning()
  const packets: Packet[] = []
  const body = `${Array<string>(600).fill('x'.repeat(99)).join('\n')}\n`
  const provider = builds(packets, (cwd) => {
    for (let i = 0; i < 8; i += 1) writeFileSync(join(cwd, `src/f${String(i)}.ts`), body)
  }, RETURN)
  for (let at = 0; at < 5 && packets.length < 2; at += 1) await tick(w.db, w.root, provider)
  const again = packets[1]?.prompt ?? ''
  expect(again).toContain('# Refused — rebuild only these spans')
  expect(again).toMatch(/^# src\/f\d\.ts not inlined: /m)
  expect(Buffer.byteLength(again, 'utf8')).toBeLessThanOrEqual(PROMPT)
})

test('D3 D5 the diff block gives way to the text beside it', () => {
  const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+export const a = 1'
  expect(fitted('# head', diff, '')).toBe(`# head\n\n\`\`\`\`diff\n${diff}\n\`\`\`\``)
  const cut = fitted('# head', diff, 'x'.repeat(PROMPT / 2))
  expect(cut).toMatch(/^# src\/a\.ts not inlined: /m)
  expect(cut).not.toContain('+export const a')
})

test('only a builder exit reads as stopped', () => {
  expect(stopped('step 2 build refused by outside_specialist\n\noutside_specialist stopped\n\nspans:\n  - ruling:run.token_wall\n')).toBe(true)
  expect(stopped('step 2 build refused by outside_specialist\n\nrails: src/a.ts outside the fence\n\nspans:\n  - src/a.ts\n')).toBe(false)
  expect(stopped('step 3 build refused by checks\n\nnpm run lint exit 3\n\nspans:\n  - npm run lint\n')).toBe(false)
  expect(stopped('step 4 review refused by code_quality\n\ncode_quality refuse\n\nspans:\n  - src/a.ts:6\n')).toBe(false)
})
