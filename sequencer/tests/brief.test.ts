import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, test, vi } from 'vitest'
import { walk } from '../../checks/tree.ts'
import { rulings } from '../../cli/brief.ts'
import { MAP } from '../../cli/map.ts'
import { row } from '../../precedents/lookup.ts'
import { distilled, keep, type Precedent, type Source } from '../../precedents/store.ts'
import type { Packet, Provider } from '../../providers/kind.ts'
import { logged, ofKind, runRows } from '../../store/events.ts'
import { refuse } from '../../runner/index.ts'
import { seat } from '../../runner/rules.ts'
import { edit, filesOf, record, recorded } from '../../store/files.ts'
import { holdOf, release, retried, returnToLane } from '../../store/holds.ts'
import { get, priority } from '../../store/lanes.ts'
import { advance, briefed, dropPlan, end, needsCeo, requeue, retry, titles } from '../../store/plans.ts'
import { refusalRows, WHY } from '../../store/refusals.ts'
import type { SignalRow } from '../../store/signals.ts'
import { claimed, estimate, files, pointed, references, retitled, section, shape, SHARED, split, STANDING, TEMPLATE, unclear, writable, type Refused } from '../brief.ts'
import { overlong, trimmed } from '../trim.ts'
import { counted } from '../verbatim.ts'
import { mended } from '../mend.ts'
import { words } from '../signals.ts'
import { tick } from '../index.ts'
import { unhold } from '../hold.ts'
import { blocked } from '../steps.ts'
import { UNBUILT, WHY as UNBUILT_WHY } from '../reroute.ts'
import { WHOLE } from '../handout.ts'
import { fenceFor } from '../fence.ts'
import { afresh, drop, maybe, move, put, SELF, srcDir, titleOf } from '../workspace.ts'
import { git, HANDOUT } from './bases.ts'
import { approve, briefFor, CARRIED, internalPlan, moveMain, ours, plan, reads, stub, world, type World } from './world.ts'

vi.mock('../../cli/gh.ts', async (importOriginal) => ({
  ...await importOriginal<object>(),
  gh: (args: string[]) => {
    if (args[1] === 'repos/acme/widget') return { default_branch: 'main' }
    if (args[1] === 'repos/acme/widget/git/trees/main?recursive=1') return { tree: [{ path: 'src/bye.ts' }], truncated: false }
    throw new Error(`unread ${args.join(' ')}`)
  },
}))

const repo = join(import.meta.dirname, '../..')

const fixture = (name: string): string => readFileSync(join(repo, 'seats/brief_writer/tests', name), 'utf8')

const ask = fixture('ask.md')

const brief = fixture('brief.md')

const ID = 2

const briefOf = (w: World): string => maybe(w.root, ID, 'issue.md') ?? ''

const askOf = (w: World): string => maybe(w.root, ID, 'ask.md') ?? ''

const left = (w: World): string => get(w.db, 'brief.reads_left')

const hands = (w: World): unknown[] =>
  ofKind(w.db, 'release', 'return', 'retry', 'priority').map(({ kind, actor, outcome }) => ({ kind, actor, outcome }))

const listed = (w: World): string[] => recorded(w.db, ID)

const STOP = `CREATE TRIGGER stop BEFORE UPDATE OF step ON plans WHEN NEW.step = 2
  BEGIN SELECT RAISE(ABORT, 'advance refused'); END`

const on = (text: string): Refused | null => shape(text, ask, repo)

const holding = (text: string): string => expect.stringContaining(text) as string

/** The fixture with one section's bullets swapped for the lines given. */
const swap = (text: string, heading: string, lines: string[]): string =>
  text.replace(new RegExp(`(${heading}\n\n)[^#]*`), `$1${lines.join('\n')}\n\n`)

/** The fixture carrying one more line under `## Out of scope`, which the grounds read like any other. */
const saying = (line: string): string => brief.replace('- posting', `${line}\n- posting`)

const handback = (changing: string[], others: string[]): string =>
  swap(swap(brief, '## Files', ['- rails/completion-audit/index.ts', ...changing]),
    '## Who else reads what this changes', others)

/** A fixture reply retitled onto the ask the internal plan is filed with, which every brief's title must equal. */
const titled = (name: string): string => fixture(name).replace('# A seat that briefs before any build', '# let an internal plan run')

/** The reply a seat that cannot brief the ask ends with, in place of a brief. */
const asks = (question: string): string => `---\noutcome: unclear\nquestion: ${question}\n---\n`

const claims = (evidence: string): string => `---\noutcome: claimed\nevidence: ${evidence}\n---\n`

const COVERED = 'PR #9 covers it: https://github.com/acme/widget/pull/9'

function mine(): World {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, ID)
  return w
}

test('a brief on the template with every section filled passes', () => {
  expect(on(brief)).toBeNull()
})

test('a closing fence after the standing lines passes', () => {
  expect(on(`${brief.trimEnd()}\n\`\`\`\n`)).toBeNull()
})

test('a --- and a sign-off after the standing lines pass', () => {
  expect(on(`${brief.trimEnd()}\n\n---\nsigned off by the brief writer\n`)).toBeNull()
})

const UNCARRIED = { span: '## Standing', reason: '## Standing does not carry the standing lines unchanged' }

test('a changed, reordered or missing standing line: refused', () => {
  expect(on(swap(brief, '## Standing', STANDING.map((l) => l.replace('forced push', 'forced pushes'))))).toEqual(UNCARRIED)
  expect(on(swap(brief, '## Standing', [...STANDING].reverse()))).toEqual(UNCARRIED)
  expect(on(swap(brief, '## Standing', STANDING.slice(1)))).toEqual(UNCARRIED)
})

test('a fence before the standing lines: refused', () => {
  expect(on(swap(brief, '## Standing', ['```', ...STANDING]))).toEqual(UNCARRIED)
})

test('empty section, off-tree path, present `(new)` path: refused', () => {
  expect(on(swap(brief, '## Out of scope', []))).toMatchObject({ span: '## Out of scope' })
  expect(on(fixture('absent-file.md'))).toMatchObject({ span: 'sequencer/nowhere.ts' })
  expect(on(swap(brief, '## Cases', ['- D1 a run writes `results/board.jsonl`', '- D2 a malformed reply is refused']))).toBeNull()
  expect(on(swap(brief, '## Files', ['- sequencer/brief.ts (new)'])))
    .toMatchObject({ span: 'sequencer/brief.ts', reason: holding('already in the tree') })
})

test('force push, squash, person, address refused; a repo is not', () => {
  expect(on(saying('- force push the branch once the base moves'))).toMatchObject({ span: 'force push' })
  expect(on(saying('- squash the two commits into one'))).toMatchObject({ span: 'squash' })
  expect(on(saying('- the builder force-pushes the branch'))).toMatchObject({ span: 'the builder force-pushes' })
  expect(on(saying('- Squash the commits before step 8'))).toMatchObject({ span: 'Squash' })
  expect(on(saying('- keep the row Sam Hartley signed off'))).toMatchObject({ span: 'Sam Hartley' })
  expect(on(saying('- mail coo@example.com when it lands'))).toMatchObject({ span: 'coo@example.com' })
  expect(on(saying('- CaliperForge keeps the caliperforge/widget fork'))).toBeNull()
})

test('a line forbidding force push or naming `squash` is no ask', () => {
  expect(on(saying('- no send carries a `+` refspec or `--force`, and it never force pushes'))).toBeNull()
  expect(on(saying('- a plan with no open PR still goes through `squash` and `renamed`'))).toBeNull()
  expect(on(saying('- `squash` (push.ts:502) `returns the base`'))).toBeNull()
  expect(on(saying('- the commits pushed upstream are squashed to one commit'))).toBeNull()
  expect(on(saying('- the step-8 squash'))).toBeNull()
  expect(on(saying('- No force-push.'))).toBeNull()
  expect(on(saying('- Editing past commit messages. That would rewrite history.'))).toBeNull()
  expect(on(saying('- force push the branch, not a merge'))).toMatchObject({ span: 'force push' })
})

test('a brief asking the builder for shell work is refused', () => {
  const shell = 'the builder holds no shell'
  expect(on(saying('- run the tests in the checkout'))).toMatchObject({ span: 'run the tests' })
  expect(on(saying('- run the tests in the checkout'))?.reason).toContain(shell)
  expect(on(saying('- count what npm test writes'))?.reason).toContain(shell)
  expect(on(saying('- report the git log for the branch'))?.reason).toContain(shell)
})

test('shell: code that runs a command is not an ask', () => {
  expect(on(saying('- the ready gate runs git add in the parent repo when src is missing'))).toBeNull()
  expect(on(saying('- step 3 re-runs the whole command once on a timeout'))).toBeNull()
  expect(on(saying('- the builder runs the tests before it hands back'))?.reason).toContain('the builder holds no shell')
  expect(on(saying('1. Then run npm test'))?.reason).toContain('the builder holds no shell')
})

/** `text` with `n` more lines under `## Out of scope`. */
const padded = (text: string, n: number): string => text.replace('- posting', `${Array.from({ length: n }, () => '- a line').join('\n')}\n- posting`)

test('a brief over the line ceiling is refused on the cap', () => {
  expect(on(padded(brief, 51))).toEqual({ span: '100 lines', reason: 'the brief is 101 lines' })
})

const twice = fixture('ruled-ask.md')

/** The ruled ask with each ruling again under another D row: four 5-line blocks. */
const ruled = `${twice}${twice.slice(twice.indexOf('\n## ')).replaceAll('applies to: D', 'applies to: D1')}`

const blocks = ruled.split(/^(?=## )/m).slice(1).map((s) => s.split('\n').filter((l) => /^[a-z ]+: /.test(l)).join('\n'))

/** The fixture with `kept` under `## Rulings`. */
const under = (kept: string[]): string => brief.replace('\n## Settled facts', `\n## Rulings\n\n${kept.join('\n\n')}\n\n## Settled facts`)

/** A brief of `own` lines of its own, carrying the four ruling blocks under `## Rulings`. */
const ruling = (own: number): string => padded(under(blocks), own - 56)

test('ruling lines copied from the ask are not counted', () => {
  expect(counted(ruling(90), ruled)).toBe(90)
  expect(shape(ruling(90), ruled, repo)).toBeNull()
})

const verbatim = fixture('verbatim-ask.md')

/** A brief of `own` lines besides `block`, which it carries at the end of `## Approach`. */
const carrying = (block: string, own: number): string => padded(brief.replace('\n## Settled facts', `\n${block}\n\n## Settled facts`), own - 51)

const BLOCK = '```yaml\nseat: brief_writer\neffort: high\n```'

test('a word-for-word block carried whole is not counted', () => {
  expect(shape(carrying(BLOCK, 100), verbatim, repo)).toBeNull()
  expect(shape(carrying(BLOCK, 101), verbatim, repo))
    .toEqual({ span: '100 lines', reason: 'the brief is 101 lines, besides the 4 it copies from the ask' })
})

test('the block with one byte changed counts toward the cap', () => {
  expect(shape(carrying(BLOCK.replace('high', 'low'), 100), verbatim, repo)).toEqual({ span: '100 lines', reason: 'the brief is 104 lines' })
})

test('overlong measures the lines a brief does not copy', () => {
  expect(overlong(ruling(110), ruled, repo, false)).toBe(110)
})

test('a handback format change names both readers or is refused', () => {
  const unaffected = ['- sequencer/workspace.ts:44 — reads the D rows, unaffected']
  expect(on(handback([], unaffected))).toMatchObject({ span: 'sequencer/rails.ts' })
  expect(on(handback(['- sequencer/rails.ts'], unaffected)))
    .toMatchObject({ span: 'rails/tight/prose.ts', reason: holding('the handback format') })
  expect(on(handback([], ['- sequencer/rails.ts — reads it', '- rails/tight/prose.ts — reads it']))).toBeNull()
})

test('the handback format beside an unrelated path is two jobs', () => {
  const readers = ['- sequencer/rails.ts', '- rails/tight/prose.ts']
  expect(on(handback([...readers, '- store/plans.ts'], ['- nothing else'])))
    .toMatchObject({ span: 'store/plans.ts', reason: holding('two jobs in one brief') })
  expect(on(handback([...readers, '- sequencer/tests/brief.test.ts:116-129'], ['- nothing else']))).toBeNull()
})

test('D1 D2: the audit moves the format only in its blocks', () => {
  const at = (lines: string): string => swap(brief, '## Files', [`- rails/completion-audit/index.ts${lines}`, '- store/verdict.ts'])
  expect(on(at(':62-70'))).toBeNull()
  for (const lines of ['', ':90-102', ':60-95']) expect(on(at(lines))).toMatchObject({ span: 'sequencer/rails.ts' })
})

test('D1-D3: a Files row on a file over 300 lines names its range', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ranged-'))
  git(dir, ['init', '-q'])
  mkdirSync(join(dir, 'a'))
  writeFileSync(join(dir, 'a/long.ts'), Array.from({ length: 301 }, () => 'x').join('\n'))
  writeFileSync(join(dir, 'a/short.ts'), Array.from({ length: 299 }, () => 'x').join('\n'))
  const row = (...lines: string[]): Refused | null =>
    shape(swap(swap(brief, '## Files', lines), '## Files to read', ['- a/short.ts — read']), ask, dir)
  const other = '- a/short.ts:3 — called from `a/long.ts:12`'
  const refused = { span: 'a/long.ts', reason: 'a/long.ts is 301 lines; name the range' }
  expect(row('- a/long.ts:40')).toEqual(refused)
  expect(row('- a/long.ts')).toEqual(refused)
  expect(row('- a/long.ts:40-90')).toBeNull()
  expect(row('- a/long.ts:40-90', other)).toBeNull()
  expect(row('- a/long.ts:40', other)).toEqual(refused)
  expect(row('- a/short.ts:40')).toBeNull()
  expect(row('- a/short.ts')).toBeNull()
  expect(row('- a/new.ts (new)')).toBeNull()
  expect(row('- a/long.ts (new)')).toMatchObject({ span: 'a/long.ts', reason: holding('already in the tree') })
  expect(row('- a/long.ts (deleted)')).toBeNull()
  expect(row('- a/gone.ts (deleted)')).toMatchObject({ span: 'a/gone.ts', reason: holding('is not in the checkout') })
  mkdirSync(join(dir, 'a/sub'))
  expect(row('- `.gitmodules` (new)', '- `a/sub`')).toBeNull()
})

test('D1-D4: a dependency name cites its .d.ts line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settled-'))
  const sdk = '@anthropic-ai/claude-agent-sdk'
  const token = 'sandbox.network.strictAllowlist'
  mkdirSync(join(dir, 'a'))
  mkdirSync(join(dir, 'node_modules', sdk), { recursive: true })
  writeFileSync(join(dir, 'a/short.ts'), 'export const x = 1\n')
  writeFileSync(join(dir, 'a/short.py'), '')
  writeFileSync(join(dir, 'node_modules', sdk, 'sdk.d.ts'),
    ['// sdk', '', '', 'export type SandboxSettings = {', '  network?: {', '    strictAllowlist?: boolean', '  }', '}', ''].join('\n'))
  const listing = (deps: Record<string, string>): void => { writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: deps })) }
  const named = (name: string, file = 'a/short.ts', facts = ['- none: every name the change uses is in this checkout']): Refused | null =>
    shape(swap(swap(swap(brief, '## Files', [`- ${file}`]), '## Files to read', ['- a/short.ts — read']), '## Settled facts', facts)
      .replace('`issue.md`', `\`${name}\``), ask, dir)
  listing({ [sdk]: '1' })
  expect(named(token)).toEqual({ span: token,
    reason: `${token} is SandboxSettings at node_modules/${sdk}/sdk.d.ts:4, cited nowhere under ## Settled facts; paste that definition there` })
  expect(named(token, 'a/short.ts', [`- SandboxSettings — node_modules/${sdk}/sdk.d.ts:4 \`network?: { strictAllowlist?: boolean }\``])).toBeNull()
  expect(named(token, 'a/short.py')).toBeNull()
  expect(named('sandbox.network.loose')).toBeNull()
  listing({})
  expect(named(token)).toBeNull()
  listing({ [sdk]: '1' })
  expect(on(brief)).toBeNull()
  expect(named('x')).toBeNull()
  writeFileSync(join(dir, 'a/short.ts'), 'export interface Local {\n  strictAllowlist: boolean\n}\n')
  expect(named(token)).toBeNull()
})

test('D1-D4: an off-tree path names tracked files ending with it', () => {
  const refusal = (tracked: string[], path: string): Refused | null => {
    const dir = mkdtempSync(join(tmpdir(), 'meant-'))
    git(dir, ['init', '-q'])
    for (const file of tracked) {
      mkdirSync(join(dir, file, '..'), { recursive: true })
      writeFileSync(join(dir, file), '')
    }
    git(dir, ['add', '-A'])
    return shape(swap(brief, '## Files', [`- ${path}`]), ask, dir)
  }
  const each = 'tests/each.test.ts'
  expect(refusal([`sequencer/${each}`], each))
    .toEqual({ span: each, reason: `${each} is not in the checkout; did you mean sequencer/${each}?` })
  expect(refusal([`sequencer/${each}`, `cli/${each}`], each))
    .toEqual({ span: each, reason: `${each} is not in the checkout; did you mean cli/${each}, sequencer/${each}?` })
  expect(refusal(['a', 'b', 'c', 'd'].map((d) => `${d}/${each}`), each))
    .toEqual({ span: each, reason: `${each} is not in the checkout; did you mean a/${each}, b/${each}, c/${each}?` })
  expect(refusal([`sequencer/${each}`], 'results/board.jsonl')).toEqual({ span: 'results/board.jsonl',
    reason: 'results/board.jsonl is not in the checkout; a path only a run of the change writes goes under ## Cases, and one the job writes is marked (new) under ## Files' })
})

const lua = 'seats/modes/build.md'

const prompt = (rows: string[], others: string[]): string =>
  swap(swap(brief, '## Files', rows), '## Who else reads what this changes', others)

test('a seat prompt row above its fence is no format change', () => {
  expect(on(prompt([`- ${lua}:7`, '- profiles/solana-foundation/pay-kit.yml:8'], ['- nothing else']))).toBeNull()
})

test('a prompt row in its fence, or with no line, changes format', () => {
  const summary = String(readFileSync(join(repo, lua), 'utf8').split('\n').findIndex((l) => l.startsWith('summary:')) + 1)
  const readers = ['- sequencer/rails.ts', '- rails/tight/prose.ts']
  const later = `- ${lua}:7 — the body; \`:${summary}\` the summary row`
  for (const row of [`- ${lua}:${summary}`, `- ${lua}:7-${summary}`, `- ${lua}:7,${summary}`, later, `- ${lua}`]) {
    expect(on(prompt([row], ['- nothing else']))).toMatchObject({ span: 'sequencer/rails.ts' })
    expect(on(prompt([row, '- store/plans.ts'], readers)))
      .toMatchObject({ span: 'store/plans.ts', reason: holding('two jobs in one brief') })
  }
})

test('D1: build.md in its fence beside store/plans.ts is two jobs', () => {
  expect(on(prompt(['- seats/modes/build.md:25', '- store/plans.ts'], ['- sequencer/rails.ts', '- rails/tight/prose.ts'])))
    .toMatchObject({ span: 'store/plans.ts', reason: holding('two jobs in one brief') })
})

test('D2: fix.md in its fence with no readers is refused', () => {
  expect(on(prompt(['- seats/modes/fix.md:12'], ['- nothing else']))).toMatchObject({ span: 'sequencer/rails.ts' })
})

test('D3: build.md above its fence is no format change', () => {
  expect(on(prompt(['- seats/modes/build.md:5', '- store/plans.ts:249-253'], ['- nothing else']))).toBeNull()
})

test('D1-D3: a prompt with no fence changes no format', () => {
  const python = 'seats/python_specialist'
  expect(on(prompt([`- ${python}/prompt.md:17-18`, `- ${python}/manifest.yaml`], ['- nothing else']))).toBeNull()
  expect(on(prompt([`- ${python}/prompt.md`, '- store/plans.ts:249-253'], ['- nothing else']))).toBeNull()
  expect(on(prompt(['- seats/go_specialist/prompt.md'], ['- nothing else']))).toMatchObject({ span: 'sequencer/rails.ts' })
})

test('the completion audit is a format change, line or not', () => {
  const unaffected = ['- nothing else']
  expect(on(handback([], unaffected))).toMatchObject({ span: 'sequencer/rails.ts' })
  expect(on(handback([], unaffected).replace('- rails/completion-audit/index.ts', '- rails/completion-audit/index.ts:95')))
    .toMatchObject({ span: 'sequencer/rails.ts' })
})

test('the missing part is the span; one D row is its own section', () => {
  expect(on(fixture('no-must-not-break.md'))).toMatchObject({ span: '## Must not break' })
  expect(on(fixture('one-case.md'))).toMatchObject({ span: '## Cases' })
})

test('D1 D2 an outside brief may carry a conventional title', () => {
  const drifts = ask.replace('# A seat that briefs before any build', '# PayKit interface drifts')
  const feat = brief.replace('# A seat that briefs before any build', '# feat(php): Config::fromEnv reads prefixed variables')
    .replace('\n## Cases', '\n## Reproduced\n\n- command: `npm run test -- sequencer/tests/brief.test.ts`\n- expect: fails\n\n## Cases')
  expect(shape(feat, drifts, repo, true)).toBeNull()
  expect(shape(feat, drifts, repo)).toMatchObject({ span: '# <title>' })
  expect(shape(brief.replace('# A seat', '# Some seat'), ask, repo, true)).toMatchObject({ span: '# <title>' })
  expect(retitled(feat, drifts, true)).toBe(feat)
})

test('a reply with no **What:** line is not retitled', () => {
  const question = 'I could not brief this: the router it needs is not on main.\n'
  expect(retitled(question, ask, false)).toBe(question)
  expect(unclear(retitled(question, ask, false))).toBe(question.trim())
})

test('a wrong title, dropped line or misordered part is refused', () => {
  expect(on(brief.replace('# A seat', '# Some seat'))).toMatchObject({ span: '# <title>' })
  expect(on(brief.replace('# A seat that briefs before any build\n', ''))).toMatchObject({ span: '# <title>' })
  expect(on(brief.replace(/^\*\*Why:.*$/m, ''))).toMatchObject({ span: '**Why:**' })
  const flipped = brief.replace('## Tests', '## X').replace('## Out of scope', '## Tests').replace('## X', '## Out of scope')
  expect(on(flipped)).toMatchObject({ span: '## Out of scope' })
})

test('only an unclear fence carries a question back to the COO', () => {
  expect(unclear(fixture('unclear.md'))).toBe('is the GitHub comment part of this change or its own issue?')
  expect(unclear(brief)).toBeNull()
  expect(unclear('---\noutcome: unclear\n---\n')).toBeNull()
})

test('a question naming an issue keeps everything after the #', () => {
  expect(unclear(asks('Has #3a landed, and on which commit?'))).toBe('Has #3a landed, and on which commit?')
})

test('bare prose is the question itself; a titled brief is not', () => {
  expect(unclear('I could not brief this: the router it needs is not on main.\n')).toBe('I could not brief this: the router it needs is not on main.')
  expect(unclear(brief)).toBeNull()
  expect(unclear('')).toBeNull()
})

test('D1: a claimed fence, bare or wrapped, gives its evidence', () => {
  expect(claimed(claims('PR #9'))).toBe('PR #9')
  expect(claimed(`Covered.\n\n\`\`\`yaml\n${claims('PR #9')}\`\`\`\n`)).toBe('PR #9')
  expect(claimed(claims(COVERED))).toBe(COVERED)
})

test('D2: no evidence, a brief or another fence is no claim', () => {
  expect(claimed(brief)).toBeNull()
  expect(claimed(fixture('unclear.md'))).toBeNull()
  expect(claimed(asks('which?'))).toBeNull()
  expect(claimed('---\noutcome: command\nrun: cf gh refile a/b#1 a/c\n---\n')).toBeNull()
  expect(claimed('---\noutcome: claimed\n---\n')).toBeNull()
  expect(unclear(claims(COVERED))).toBeNull()
  expect(split(claims(COVERED))).toBeNull()
})

test('a fence wrapped in a code block still splits', () => {
  const parts = '---\noutcome: split\nparts:\n  - title: a\n    what: w\n    why: y\n    ends: e\n  - title: b\n    what: w\n    why: y\n    ends: e\n---'
  expect(split(`Two jobs.\n\n\`\`\`yaml\n${parts}\n\`\`\`\n`)?.map((p) => p.title)).toEqual(['a', 'b'])
  expect(split(`Two jobs.\n\n${parts}\n`)?.map((p) => p.title)).toEqual(['a', 'b'])
  expect(unclear(`Two jobs.\n\n\`\`\`\n${parts}\n\`\`\``)).toBeNull()
})

/** A three-part split fence whose part c follows two parts, which the one-letter `after` refuses. */
const TWO_AFTERS = ['---', 'outcome: split', 'parts:',
  ...['a', 'b', 'c'].flatMap((t) => [`  - title: ${t}`, '    what: w', '    why: y', '    ends: e']), '    after: a, b',
  '---', ''].join('\n')

test('D1, D3, D4: a split fence that fails is refused on its own', () => {
  expect(on(TWO_AFTERS)).toEqual({ span: 'after:', reason: holding("part c's after: a, b") })
  expect(on(TWO_AFTERS.replace('a, b', '[a, b]'))).toEqual({ span: 'after:', reason: holding("part c's after: a,b") })
  expect(split(TWO_AFTERS)).toBeNull()
  expect(split(TWO_AFTERS.replace('a, b', '[a, b]'))).toBeNull()
  expect(on(TWO_AFTERS.replace('    ends: e\n    after: a, b\n', '    after: b\n'))?.span).toBe('split fence')
  expect(split(TWO_AFTERS.replace('a, b', 'b'))).not.toBeNull()
  expect(on(TWO_AFTERS.replace('a, b', 'b'))).toEqual({ span: '# <title>', reason: "the title is not the ask's" })
  expect(on(asks('which?'))?.span).toBe('# <title>')
  expect(on(claims(COVERED))?.span).toBe('# <title>')
  expect(on(TWO_AFTERS.replace('a, b', 'b: c'))).toEqual({ span: 'split fence', reason: 'the split fence does not read from this line: after: b: c' })
  expect(on(SCOREBOARD.replace(/\n {4}measure: .*/, ''))).toEqual({ span: 'split fence', reason: holding('at least two parts, or one measure part') })
})

/** A one-part measure split whose `measure:` holds `: `, as a whole reply. */
const SCOREBOARD = `---
outcome: split
parts:
  - title: "solana-score toolchain setup fails on the build host: agave-install init exits 1 for every pinned Solana version and no solana binary exists"
    what: Run .cf/measure/scoreboard-solana-fuzz.sh again on the five targets at --budget 3000000, launched from a tick so it gets active_release/bin on PATH from launchd/tick.sh:18-19 (#2624). No file in this checkout changes.
    why: Plan 2617 ran before #2624. Each of its five rows is a 0-token failure: agave-install init exited 1 for 1.17.34, 2.1.21, 2.1.14 and 1.15.2, and anchor build failed for pyth-lazer-3.2. Those rows measure nothing.
    ends: scores/solana-fuzz/summary.md has no row whose reason is that agave-install init or anchor build exited 1, or the new job.log quotes the agave-install init or anchor build stderr line for each row that does.
    after: none
    measure: Report each of the five targets' verdict, reason, tokens and dollars from the new run. Use only new rows and carry none over from plan 2617. For each row that still fails at agave-install init or anchor build, quote the exact stderr line from job.log. Make no claim about PATH, the avm version or which binaries exist unless a job.log line quotes it. If a stderr line names a cause other than PATH, file it as its own code ticket that quotes the line. Command: \`.cf/measure/scoreboard-solana-fuzz.sh\`, launched from a tick, at --budget 3000000.
---`

/** The same shape of fence, under a paragraph and in a bare code block. */
const EULER = `One measurement, no build.

\`\`\`
---
outcome: split
parts:
  - title: "116a: Euler r13 measure: M01PublicAllocator constructor under medusa 1.5.1 on 12c0220 at the default deploy gas cap"
    what: No file changes. Build the pair gate's pre tree on 12c0220 the way src/pair.ts:31-44 does (worktree, submodules, target.json patches, harness copy, medusa.json with targetContracts [M01PublicAllocator]). Then run medusa 1.5.1 there once with targets/euler-earn-m01/medusa.json unchanged (transactionGasLimit 12500000 at line 32, no blockGasLimit).
    why: The builder of plan 2727 can't run medusa or forge on the Euler tree. The default-cap run is the baseline that tells an out-of-gas submitCap → IdleVault.asset() revert apart from a trailing-calldata one.
    ends: For 12c0220 at the default cap, the report says whether the constructor reaches its last line and gives the gas it used.
    after: none
    measure: Counts the constructor outcome and gas used at transactionGasLimit 12500000 on 12c0220. Run on fuzz-rig main in ~/cf_work/measure/2731/: \`fuzz-rig install targets/euler-earn-m01\`, build the pre tree on 12c0220 as src/pair.ts:31-44 does, then run \`medusa fuzz --config medusa.json\` there with medusa.json unchanged.
---
\`\`\``

test('a one-part measure split reads as one measure part', () => {
  for (const reply of [SCOREBOARD, EULER]) {
    const measure = /^ {4}measure: (.*)$/m.exec(reply)?.[1]
    expect(split(reply)).toEqual([expect.objectContaining({ after: 'none', measure })])
  }
})

test('step 1 fires the seat once, saves the brief, goes to build', async () => {
  const w = mine()
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  expect(titleOf(w.root, ID)).toBe('let an internal plan run')
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p))))[0]

  expect(fired).toMatchObject({ step: 1, name: 'ruling', outcome: 'pass' })
  expect(packets.map((p) => p.tools)).toEqual([['Read', 'Glob', 'Grep', 'Bash(cf look:*)', 'mcp__github__read']])
  expect(Object.keys(packets[0]?.servers ?? {})).toEqual(['github'])
  expect(packets[0]?.refuse('src/hello.ts')).toMatchObject({ origin_ref: 'seat.write_paths' })
  expect(shape(briefOf(w), askOf(w), srcDir(w.root, ID))).toBeNull()
  expect(titleOf(w.root, ID)).toBe('let an internal plan run')
  expect(runRows(w.db).find((r) => r.step === 1)).toMatchObject({ seat: 'brief_writer', exit: 0 })
  expect(plan(w.db, ID).step).toBe(2)
})

test('a throw at the advance takes the file list back with it', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  w.db.exec(STOP)

  await expect(tick(w.db, w.root, stub(CARRIED))).rejects.toThrow(/advance refused/)
  expect(plan(w.db, ID).step).toBe(1)
  expect(listed(w)).toEqual([])

  w.db.exec('DROP TRIGGER stop')
  await tick(w.db, w.root, stub(CARRIED))
  expect(plan(w.db, ID).step).toBe(2)
  expect(listed(w)).toEqual(['src/hello.ts'])
})

test('the seat packet carries the template under the ask', async () => {
  const w = mine()
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))

  const prompt = packets[0]?.prompt ?? ''
  expect(prompt).toContain(TEMPLATE)
  expect(prompt.indexOf(TEMPLATE)).toBeGreaterThan(prompt.indexOf('# let an internal plan run'))
  expect(prompt).not.toContain('\n# Your last brief\n')
  expect(prompt).not.toContain('\n# Your last question\n')
})

test('D3 the packet lists long files after the template', async () => {
  const w = mine()
  const packets: Packet[] = []
  moveMain(w.root, 'long.ts', 'x\n'.repeat(WHOLE))
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))

  const prompt = packets[0]?.prompt ?? ''
  expect(prompt).toContain('\n# Files over 300 lines\n')
  expect(prompt).toContain('- long.ts — 301 lines')
  expect(prompt.indexOf('\n# Files over 300 lines\n')).toBeGreaterThan(prompt.indexOf(TEMPLATE))
})

test('D1-D3 an ask naming a format file lists its readers', async () => {
  const fired = async (w: World): Promise<string> => {
    const packets: Packet[] = []
    await tick(w.db, w.root, stub(CARRIED))
    await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))
    return packets[0]?.prompt ?? ''
  }
  const w = mine()
  put(w.root, ID, 'ask.md', '# let an internal plan run\n\nMove the summary row in `seats/modes/build.md`.\n')
  const prompt = await fired(w)
  expect(prompt).toContain('\n# Shared formats\n')
  const formats = prompt.slice(prompt.indexOf('\n# Shared formats\n')).split('\n\n# ')[0] ?? ''
  for (const reader of SHARED.flatMap((f) => f.readers)) expect(formats).toContain(`\`${reader}\``)
  const plain = await fired(mine())
  expect(plain).toContain(TEMPLATE)
  expect(plain).not.toContain('# Shared formats')
})

/** One maintainer row on `file`, kept and distilled for `repo` in the world's store. */
function stored(w: World, repo: string, file: string): Precedent {
  const source: Source = { repo, number: 3, title: 'T', merged_at: '2026-10-01T00:00:00Z', merger: null, files: [file], issues: [] }
  const precedent: Precedent = { area: file, decision: 'd', why: 'w', said_by: 'm', role: 'maintainer', source: `https://github.com/${repo}/pull/3` }
  keep(w.db, source, [])
  distilled(w.db, source, [precedent], 0)
  return precedent
}

test('D1 an outside packet carries the row on its file', async () => {
  const w = world('warm', undefined, HANDOUT)
  const precedent = stored(w, 'acme/widget', 'src/bye.ts')
  put(w.root, 1, 'ask.md', '# hello\n\n- **D1** change `src/bye.ts`\n')
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  approve(w.db, w.target)
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))

  expect(packets[0]?.prompt).toContain(`## Precedents\n\n${row(precedent)}`)
})

test('D2 an internal packet carries no ## Precedents', async () => {
  const w = mine()
  const precedent = stored(w, SELF, 'src/hello.ts')
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))

  expect(packets[0]?.prompt).toContain('# brief_writer')
  expect(packets[0]?.prompt).not.toContain('\n## Precedents\n')
  expect(packets[0]?.prompt).not.toContain(row(precedent))
})

test('the packet opens on the checkout map; no MAP.md is written', async () => {
  const w = mine()
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))

  expect(packets[0]?.prompt).toMatch(/^# MAP\.md — written by `cf map`\n/)
  expect(existsSync(join(srcDir(w.root, ID), MAP))).toBe(false)
})

const FAILS = [
  ['no-must-not-break.md', '## Must not break'],
  ['one-case.md', '## Cases'],
  ['absent-file.md', 'sequencer/nowhere.ts'],
] as const

test('a misshapen reply refuses step 1 and writes no brief', async () => {
  for (const [name, span] of FAILS) {
    const w = mine()
    await tick(w.db, w.root, stub(CARRIED))
    const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, titled(name))))[0]
    expect(fired).toMatchObject({ step: 1, outcome: 'refuse', state: 'retried', spans: [span] })
    expect(maybe(w.root, ID, 'issue.md')).toBeNull()
    expect(titles(w.db, 'pr_path')).toEqual([null])
  }
})

test('D2 a split fence that fails refuses step 1 on its own', async () => {
  for (const [reply, span] of [[TWO_AFTERS, 'after:'], [TWO_AFTERS.replace('    ends: e\n    after: a, b\n', ''), 'split fence'],
    [TWO_AFTERS.replace('a, b', 'b: c'), 'split fence']]) {
    const w = mine()
    await tick(w.db, w.root, stub(CARRIED))
    const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, reply)))[0]
    expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: [span], note: holding('brief_writer: ') })
    expect(fired?.note).not.toContain('the title is not the ask')
    expect(maybe(w.root, ID, 'split.md')).toBeNull()
    expect(maybe(w.root, ID, 'issue.md')).toBeNull()
  }
})

/** A world whose first brief was turned back on its shape, parked on the step 0 the refusal rewound to. */
async function turnedBack(): Promise<World> {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, titled('no-must-not-break.md')))
  return w
}

test('the seat refires with its last brief and the shape refusal', async () => {
  const w = await turnedBack()
  const packets: Packet[] = []
  const reply = titled('no-must-not-break.md')
  expect(maybe(w.root, ID, 'brief.refused.md')).toBe(reply)
  await tick(w.db, w.root, stub(CARRIED))

  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))
  expect(packets[0]?.prompt).toContain(`# Your last brief\n\n${reply}`)
  expect(packets[0]?.prompt).toContain('## Must not break is missing or out of order')
  expect(packets[0]?.prompt).not.toContain('write the whole brief again')
  expect(shape(briefOf(w), askOf(w), srcDir(w.root, ID))).toBeNull()
  expect(maybe(w.root, ID, 'brief.refused.md')).toBeNull()
})

test('a brief saved after a shape refusal leaves no refusal', async () => {
  const w = await turnedBack()
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED))
  expect(maybe(w.root, ID, 'refusal.md')).toBeNull()

  expect((await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p))))[0])
    .toMatchObject({ step: 2, outcome: 'pass' })
  expect(packets[0]?.prompt).not.toContain('# Refused')
})

/** The brief the stub writes on this plan's checkout. */
const plain = (w: World): string => briefFor('\n# Issue\n# let an internal plan run', srcDir(w.root, ID))

const longer = (text: string): string =>
  text.replace('- everything the ask does not name', ['- everything the ask does not name', ...Array.from({ length: 61 }, () => '- a line')].join('\n'))

/** A world whose first brief, `reply` of the stub's made 61 lines longer, was refused on its length; ticked to the fire after. */
async function overran(reply = (b: string): string => b): Promise<World> {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  const writer: Provider = { ...stub(CARRIED), fire: (p) => stub(CARRIED, 0, undefined, undefined, longer(reply(briefFor(p.prompt, p.cwd)))).fire(p) }
  const fired = (await tick(w.db, w.root, writer))[0]
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['100 lines'] })
  await tick(w.db, w.root, stub(CARRIED))
  return w
}

/** A world whose step 1 reply was the stub's brief, edited by `edit`, under another title. */
async function misnamed(edit = (b: string): string => b): Promise<{ w: World; fired: unknown }> {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  const writer: Provider = { ...stub(CARRIED), fire: (p) =>
    stub(CARRIED, 0, undefined, undefined, edit(briefFor(p.prompt, p.cwd).replace('# let an internal plan run', '# Some other title'))).fire(p) }
  return { w, fired: (await tick(w.db, w.root, writer))[0] }
}

test('D1: an internal brief with only a wrong title is retitled', async () => {
  const edits = [(b: string): string => b, (b: string): string => `Here is the brief.\n\n${b}`,
    (b: string): string => b.replace('# Some', '## Some'), (b: string): string => b.replace('# Some other title\n', '')]
  for (const edit of edits) {
    const { w, fired } = await misnamed(edit)
    expect(fired).toMatchObject({ step: 1, outcome: 'pass' })
    expect(briefOf(w)).toBe(plain(w))
    expect(refusalRows(w.db, ID)).toEqual([])
  }
})

test('D2: a wrong title with another fault is refused on that', async () => {
  const { w, fired } = await misnamed((b) => b.replace('- D2 a call with no name is refused\n', ''))
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['## Cases'] })
  expect(maybe(w.root, ID, 'issue.md')).toBeNull()
})

const unstood = (b: string): string => b.replace('- no forced push', '- no forced pushes')

test('a fault the refusal spells out is fixed in one brief run', async () => {
  const { w, fired } = await misnamed((b) => unstood(b).replace('## Files\n\n- src/hello.ts\n', '## Files\n\n- src/hello.ts (new)\n'))
  expect(fired).toMatchObject({ step: 1, outcome: 'pass' })
  expect(briefOf(w)).toBe(plain(w))
  expect(runRows(w.db).filter((r) => r.seat === 'brief_writer')).toHaveLength(1)
  expect(refusalRows(w.db, ID)).toEqual([])
  expect(plan(w.db, ID).step).toBe(2)
})

test('a fixed reply with another fault keeps the fixed text', async () => {
  const cut = (b: string): string => b.replace('- D2 a call with no name is refused\n', '')
  const { w, fired } = await misnamed((b) => unstood(cut(b)))
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['## Cases'] })
  expect(maybe(w.root, ID, 'brief.refused.md')).toBe(cut(plain(w)))
})

test('a missing word-for-word block ends ## Approach', () => {
  const fixed = mended(brief, verbatim, repo)
  expect(fixed).toBe(brief.replace('\n## Settled facts', `\n${BLOCK}\n\n## Settled facts`))
  expect(shape(fixed, verbatim, repo)).toBeNull()
})

test('a missing ruling block is copied under ## Rulings', () => {
  expect(mended(brief, ruled, repo)).toBe(under(blocks))
  expect(mended(under(blocks.slice(0, 1)), ruled, repo)).toBe(under(blocks))
  expect(shape(mended(brief, ruled, repo), ruled, repo)).toBeNull()
})

test('a reply with nothing to fix comes back byte for byte', () => {
  for (const [reply, from] of [[brief, ask], [carrying(BLOCK, 60), verbatim], [ruling(90), ruled], [`${brief.trimEnd()}\n\`\`\`\n`, ask],
    [`${brief.trimEnd()}\n\n---\nsigned off by the brief writer\n`, ask], [SCOREBOARD, ruled], [asks('which?'), ruled], [claims(COVERED), ruled]] as const) {
    expect(mended(reply, from, repo)).toBe(reply)
  }
})

test('a (new) mark stays on an absent path and is never added', () => {
  const absent = swap(brief, '## Files', ['- sequencer/nowhere.ts (new)'])
  expect(mended(absent, ask, repo)).toBe(absent)
  expect(shape(mended(fixture('absent-file.md'), ask, repo), ask, repo)).toMatchObject({ span: 'sequencer/nowhere.ts' })
})

test("a (new) mark is dropped only on the held path's own row", () => {
  const nested = (held: string): string => swap(brief, '## Files', ['- old/sequencer/brief.ts (new)', '- sequencer/mend.tsx (new)', held])
  expect(mended(nested('- sequencer/brief.ts (new)'), ask, repo)).toBe(nested('- sequencer/brief.ts'))
  expect(mended(nested('- `sequencer/mend.ts:1-9` (new)'), ask, repo)).toBe(nested('- `sequencer/mend.ts:1-9`'))
})

test('D1: a length-only refusal refires as a bare trim', async () => {
  const w = await overran()
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))

  const prompt = packets[0]?.prompt ?? ''
  expect(prompt).toContain(`# Issue\n\n${longer(plain(w)).trimEnd()}\n\n# Trim it\n`)
  expect(prompt).toContain('This brief is 114 lines and the ceiling is 100: cut at least 14 lines.')
  for (const absent of ['# The files', '# MAP.md', TEMPLATE, '\n# Files over 300 lines\n']) expect(prompt).not.toContain(absent)
  expect(packets[0]?.tools).toEqual([])
  expect(packets[0]?.servers).toBeUndefined()
})

test('D2: a trim that drops a D row or a section is refused', async () => {
  const w = await overran()
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, plain(w).replace('- D2 a call with no name is refused\n', ''))))[0]
  expect(fired).toMatchObject({ step: 1, outcome: 'refuse', spans: ['D2'] })
  expect(maybe(w.root, ID, 'issue.md')).toBeNull()
  expect(trimmed(longer(plain(w)), plain(w).replace('## Out of scope\n\n- everything the ask does not name\n\n', '')))
    .toEqual({ span: '## Out of scope', reason: 'the trim dropped ## Out of scope' })
})

test('D3: a long brief with another fault reruns in full', async () => {
  const w = await overran((b) => b.replace('## Files\n\n- src/hello.ts\n', '## Files\n\n- src/hello.ts\n- src/nowhere.ts\n'))
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))
  expect(packets[0]?.prompt).toContain(TEMPLATE)
  expect(packets[0]?.prompt).toMatch(/^# MAP\.md/)
})

test('D4: a trim that keeps every row is saved as the brief', async () => {
  const w = await overran()
  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(briefOf(w)).toBe(plain(w))
})

test('an unclear reply holds for the COO and spends no retry', async () => {
  const w = mine()
  const question = 'is the comment on the issue part of this change?'
  await tick(w.db, w.root, stub(CARRIED))
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, asks(question))))[0]

  expect(fired).toMatchObject({ step: 1, outcome: 'needs_ceo', state: 'blocked_on_ceo' })
  expect(maybe(w.root, ID, 'question.md')).toBe(`${question}\n`)
  expect(maybe(w.root, ID, 'issue.md')).toBeNull()
  expect(plan(w.db, ID)).toMatchObject({ step: 1, retries: 0 })
  expect(holdOf(w.db, ID))
    .toEqual({ held_by: 'coo', held_why: `brief_writer: ${question}` })
})

test('a latest stable pin holds unfired until the director pins it', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  put(w.root, ID, 'ask.md', `${askOf(w)}\nPin \`left-pad\` exactly at the latest stable on npm.\n`)
  const packets: Packet[] = []
  const writes = (): number => runRows(w.db).filter((r) => r.seat === 'brief_writer').length
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p))))[0]

  expect(fired).toMatchObject({ step: 1, outcome: 'needs_ceo', state: 'blocked_on_ceo',
    note: holding('brief_writer: the ask pins a dependency at the latest stable') })
  expect(maybe(w.root, ID, 'question.md')).toContain('(Pin `left-pad` exactly at the latest stable on npm.)')
  expect(holdOf(w.db, ID)).toMatchObject({ held_by: 'coo' })
  expect(writes()).toBe(0)
  expect(packets.filter((p) => p.prompt.includes(TEMPLATE))).toEqual([])

  put(w.root, ID, 'ask.md', `${askOf(w)}\n## Answer from the director (2026-12-05)\n\n2.60.0 at 5e055f15c287aa3df3b1909327b69b198ee9cbc3\n`)
  returnToLane(w.db, ID, 'director')
  expect((await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p))))[0])
    .toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(writes()).toBe(1)
})

test('D3: a claimed reply holds step 1 with its evidence', async () => {
  const w = world()
  await tick(w.db, w.root, stub(CARRIED))
  approve(w.db, w.target)
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, claims(COVERED))))[0]

  expect(fired).toMatchObject({ step: 1, outcome: 'needs_ceo', state: 'blocked_on_ceo', note: `brief_writer: claimed: ${COVERED}` })
  expect(maybe(w.root, 1, 'issue.md')).toBeNull()
  expect(maybe(w.root, 1, 'question.md')).toBeNull()
  expect(plan(w.db, 1)).toMatchObject({ step: 1, retries: 0 })
  expect(holdOf(w.db, 1)).toMatchObject({ held_why: `brief_writer: claimed: ${COVERED}` })
})

const HAND_RUN = 'brief_writer: hand-run brief: it estimates 0 lines, so a person runs it; held until hand-run briefs have their own route'

const estimated = (brief: string, lines: number): string => brief.replace('## Approach\n\n', `## Approach\n\nEstimate: ${String(lines)} lines\n`)

/** A brief writer replying with the stub's brief for the checkout it is fired in, estimating `lines`. */
const estimating = (lines: number): Provider =>
  ({ ...stub(CARRIED), fire: (p) => stub(CARRIED, 0, undefined, undefined, estimated(briefFor(p.prompt, p.cwd), lines)).fire(p) })

const builds = (w: World): number => runRows(w.db).filter((r) => r.step === 2).length

test('D1 D2: a 0-line brief is saved and held at step 1', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  const fired = (await tick(w.db, w.root, estimating(0)))[0]

  expect(fired).toMatchObject({ step: 1, outcome: 'needs_ceo', state: 'blocked_on_ceo', note: HAND_RUN })
  expect(briefOf(w)).toBe(estimated(plain(w), 0))
  expect(plan(w.db, ID)).toMatchObject({ step: 1, retries: 0 })
  expect(holdOf(w.db, ID)).toMatchObject({ held_why: HAND_RUN })
  await tick(w.db, w.root, stub(CARRIED))
  expect(plan(w.db, ID).step).toBe(1)
  expect(builds(w)).toBe(0)
})

test('a 0-line brief naming only test files passes step 1', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  const testOnly = (b: string): string => b.replace('## Files\n\n- src/hello.ts\n', '## Files\n\n- src/hello.test.ts (new)\n')
  const provider: Provider = { ...stub(CARRIED), fire: (p) => stub(CARRIED, 0, undefined, undefined, testOnly(estimated(briefFor(p.prompt, p.cwd), 0))).fire(p) }

  expect((await tick(w.db, w.root, provider))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(briefOf(w)).toContain('## Files\n\n- src/hello.test.ts (new)\n')
})

test('D3: a standing 0-line brief holds a built plan at step 1', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  advance(w.db, plan(w.db, ID), 1)
  put(w.root, ID, 'issue.md', estimated(plain(w), 0))

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'needs_ceo', note: HAND_RUN })
  expect(plan(w.db, ID).step).toBe(1)
  expect(builds(w)).toBe(1)
})

test('a standing 0-line brief listing no file holds at step 1', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  advance(w.db, plan(w.db, ID), 1)
  put(w.root, ID, 'issue.md', estimated(plain(w), 0).replace('## Files\n\n- src/hello.ts\n', '## Files\n\nnone: a person runs it\n'))

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'needs_ceo', note: HAND_RUN })
  expect(builds(w)).toBe(1)
})

test('D1: a ruling on a held 0-line brief fires the writer', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, estimating(0))
  const ask = `${maybe(w.root, ID, 'ask.md') ?? ''}\n## Answer from the director (2026-11-02)\n\nwrite it\n`
  put(w.root, ID, 'ask.md', ask)
  returnToLane(w.db, ID, 'director')

  expect((await tick(w.db, w.root, estimating(3)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(estimate(briefOf(w))).toBe(3)
  expect(maybe(w.root, ID, 'ask.briefed.md')).toBe(ask)
})

test('D2: a held 0-line brief with no ruling stays held', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, estimating(0))
  const writes = (): number => runRows(w.db).filter((r) => r.seat === 'brief_writer').length
  const before = writes()
  returnToLane(w.db, ID, 'director')

  expect((await tick(w.db, w.root, estimating(3)))[0]).toMatchObject({ step: 1, outcome: 'needs_ceo', note: HAND_RUN })
  expect(writes()).toBe(before)
})

const RESEARCH = `**Question:** how long does a tick take?
**Would be wrong if:** a tick logs no time
**Done when:** the time is measured
**Measure:** time one tick
**Output:** ~/cf_work/2/
`

test('a standing 0-line brief on a research ask is held', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  put(w.root, ID, 'ask.md', `${askOf(w)}\n${RESEARCH}`)
  put(w.root, ID, 'issue.md', estimated(plain(w), 0))

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'needs_ceo', note: HAND_RUN })
  expect(plan(w.db, ID)).toMatchObject({ template: 'pr_path', lane: 'machine' })
})

test('a standing 0-line brief the measurer sent to build stays', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  logged(w.db, { plan: ID, kind: 'return', actor: 'tick', outcome: 'pass', message: `research → machine: ${UNBUILT}`, pointer: null, run: null })
  put(w.root, ID, 'ask.md', `${askOf(w)}\n${RESEARCH}\n${UNBUILT_WHY}\n\nit reads the built binary\n`)
  put(w.root, ID, 'issue.md', estimated(plain(w), 0))

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'needs_ceo', note: HAND_RUN })
  expect(plan(w.db, ID)).toMatchObject({ template: 'pr_path', lane: 'machine' })
})

test('a Measure line only under Parent ticket stays on pr_path', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  put(w.root, ID, 'ask.md', `${askOf(w)}\n**What:** time one tick\n**When it ends:** the tick is timed\n\n## Parent ticket\n\n**Measure:** time one tick\n`)
  put(w.root, ID, 'issue.md', estimated(plain(w), 0))

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'needs_ceo', note: HAND_RUN })
  expect(plan(w.db, ID)).toMatchObject({ template: 'pr_path', lane: 'machine' })
})

test('D4: a brief estimating 3 lines is written as before', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  expect((await tick(w.db, w.root, estimating(3)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
})

test('D1: a question after a shape refusal sets the refusal aside', async () => {
  const w = await turnedBack()
  const question = 'which greeting?'
  await tick(w.db, w.root, stub(CARRIED))
  const refusal = maybe(w.root, ID, 'refusal.md')
  expect(refusal).toContain('## Must not break')

  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, asks(question)))
  expect(maybe(w.root, ID, 'refusal.md')).toBeNull()
  expect(maybe(w.root, ID, 'refusal.prev.md')).toBe(refusal)
  expect(maybe(w.root, ID, 'question.md')).toBe(`${question}\n`)
})

test('a round back at step 1 keeps the brief the reviewers read', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  const saved = briefOf(w)
  advance(w.db, plan(w.db, ID), 1)

  const again = (await tick(w.db, w.root, stub(CARRIED)))[0]
  expect(again).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
  expect(briefOf(w)).toBe(saved)
  expect(runRows(w.db).filter((r) => r.step === 1)).toHaveLength(1)
})

test('a rewound built plan keeps its ticket, ask and refusal', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'running' })
  advance(w.db, plan(w.db, ID), 1)
  const hand = '# a ticket the COO wrote\n\n- D1 do the thing\n'
  put(w.root, ID, 'issue.md', hand)
  drop(w.root, ID, 'ask.md')
  expect(maybe(w.root, ID, 'refusal.md')).toContain('step 2')

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
  expect(maybe(w.root, ID, 'issue.md')).toBe(hand)
  expect(maybe(w.root, ID, 'ask.md')).toBeNull()
  expect(maybe(w.root, ID, 'refusal.md')).toContain('step 2')
  expect(runRows(w.db).filter((r) => r.step === 1)).toHaveLength(1)
})

test('D1: step 2 with no issue.md rewinds to step 1 unbuilt', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'running' })
  drop(w.root, ID, 'issue.md')

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 2, outcome: 'pass' })
  expect(plan(w.db, ID)).toMatchObject({ step: 1, state: 'running' })
  expect(runRows(w.db).filter((r) => r.step === 2)).toEqual([])
})

test('D2/D4: no ask.md or issue.md holds step 1 for a person', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  drop(w.root, ID, 'ask.md')

  const fired = (await tick(w.db, w.root, stub(CARRIED)))[0]
  expect(fired).toMatchObject({ step: 1, outcome: 'needs_ceo', state: 'blocked_on_ceo', spans: ['ask.md'] })
  expect(holdOf(w.db, ID)?.held_why).toContain('write the ask to ask.md')
  expect(runRows(w.db).filter((r) => r.seat === 'brief_writer')).toEqual([])
})

test('D3: a built plan with ask.md and no issue.md is briefed', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  advance(w.db, plan(w.db, ID), 1)
  drop(w.root, ID, 'issue.md')
  briefed(w.db, ID, { title: null, what: null, why: null, ends: null })

  const fired = (await tick(w.db, w.root, stub(CARRIED)))[0]
  expect(fired).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(maybe(w.root, ID, 'issue.md')).not.toBeNull()
  expect(titles(w.db, 'pr_path')).toEqual(['let an internal plan run'])
})

const KEYCHAIN = 'kotlin/src/main/kotlin/com/solana/keychain'

test('a standing brief keeps the files a ruling added', async () => {
  const w = world()
  await tick(w.db, w.root, stub(CARRIED))
  approve(w.db, w.target)
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  edit(w.db, 1, 'add', `${KEYCHAIN}/RemoteHttp.kt`, 'ruling', 'the client it wraps')
  advance(w.db, plan(w.db, 1), 1)

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
  expect(filesOf(w.db, 1).map((f) => f.path)).toEqual(['src/hello.ts', `${KEYCHAIN}/RemoteHttp.kt`])
  const fence = fenceFor(w.db, 1, seat(w.root, 'kotlin_specialist').manifest.write_paths)
  expect(refuse(srcDir(w.root, 1), fence, `${KEYCHAIN}/RemoteHttp.kt`)).toBeNull()
  expect(refuse(srcDir(w.root, 1), fence, `${KEYCHAIN}/Other.kt`)).toMatchObject({ origin_ref: 'seat.write_paths' })
})

test('an unbuilt plan whose brief stands records its files', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  record(w.db, ID, [])
  advance(w.db, plan(w.db, ID), 1)

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
  expect(listed(w)).toEqual(['src/hello.ts'])
})

test('D5: a built plan with issue.md keeps the brief standing', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  advance(w.db, plan(w.db, ID), 1)

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
})

const review = (state: string): SignalRow => ({ id: 1, repo: 'acme/widget', pr: 7, kind: 'review', author: 'maintainer',
  at: '2026-12-01T00:00:00.000Z', external_id: 'PRR_1', score: null, plan: ID, body: 'keep the old name', state, head: null })

const ANSWER = '## Answer from the director (2026-11-30)\n\napplies to: plan 2\ninstruction: change no code\n'

async function built(added: string): Promise<World> {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 1))
  advance(w.db, plan(w.db, ID), 1)
  put(w.root, ID, 'ask.md', `${askOf(w)}\n${added}`)
  return w
}

test('a change request on a built plan writes a new brief', async () => {
  const w = await built(words(review('CHANGES_REQUESTED')))
  const stale = `${briefOf(w)}\n${ANSWER}`
  put(w.root, ID, 'issue.md', stale)

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(briefOf(w)).not.toContain('change no code')
  expect(maybe(w.root, ID, 'ask.briefed.md')).toBe(askOf(w))
  expect(rulings(w.db, w.root)).toBe('')
  advance(w.db, plan(w.db, ID), 1)
  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
  expect(runRows(w.db).filter((r) => r.step === 1)).toHaveLength(2)
})

test('a comment or director answer keeps a built plan\'s brief', async () => {
  for (const added of [words(review('COMMENTED')), ANSWER]) {
    const w = await built(added)
    expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'the brief stands' })
    expect(runRows(w.db).filter((r) => r.step === 1)).toHaveLength(1)
  }
})

test('a change request drops the rulings above it from the ask', async () => {
  const comment = words({ ...review('COMMENTED'), body: 'rename the flag too' })
  const w = await built(`${ANSWER}\n${comment}\n${words(review('CHANGES_REQUESTED'))}`)
  const packets: Packet[] = []

  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p))))[0]
  expect(fired).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  const prompt = packets.map((p) => p.prompt).join('\n')
  expect(prompt).toContain('rename the flag too')
  expect(prompt).not.toContain('change no code')
  expect(briefOf(w)).not.toContain('change no code')
})

test('a ruling below a change request is still carried', async () => {
  const w = await built(`${words(review('CHANGES_REQUESTED'))}\n${ANSWER}`)

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', note: 'brief_writer: brief written' })
  expect(section(briefOf(w), '## Rulings')).toContain('applies to: plan 2\ninstruction: change no code')
})

const STOPPED = `step 1 brief refused\n\n# Stopped\n\n${WHY.shared}.\n`

test('afresh at step 1 sets refusal and question aside intact', () => {
  const w = mine()
  put(w.root, ID, 'refusal.md', STOPPED)
  put(w.root, ID, 'question.md', 'which file?\n')

  afresh(w.root, ID, 1)
  expect([maybe(w.root, ID, 'refusal.md'), maybe(w.root, ID, 'question.md')]).toEqual([null, null])
  expect(maybe(w.root, ID, 'refusal.prev.md')).toBe(STOPPED)
  expect(maybe(w.root, ID, 'question.prev.md')).toBe('which file?\n')
})

test('afresh at step 2 leaves the refusal the builder reads', () => {
  const w = mine()
  put(w.root, ID, 'refusal.md', STOPPED)

  afresh(w.root, ID, 2)
  expect(maybe(w.root, ID, 'refusal.md')).toBe(STOPPED)
  expect(maybe(w.root, ID, 'refusal.prev.md')).toBeNull()
})

test('afresh on a plan with neither file writes nothing', () => {
  const w = mine()

  expect(() => { afresh(w.root, ID, 1) }).not.toThrow()
  expect([maybe(w.root, ID, 'refusal.prev.md'), maybe(w.root, ID, 'question.prev.md')]).toEqual([null, null])
})

test('D2 rulings.md survives cf return, cf retry and afresh', () => {
  const w = mine()
  const ruling = '# Ruling\n\nuse bye()\n'
  put(w.root, ID, 'rulings.md', ruling)
  const park = (step: number): void => {
    requeue(w.db, ID, step)
    needsCeo(w.db, plan(w.db, ID))
  }
  for (const step of [1, 2]) {
    park(step)
    expect(unhold(w.db, w.root, ID, 'ceo')).toBe(step)
    park(step)
    afresh(w.root, ID, retried(w.db, ID, 'ceo'))
    afresh(w.root, ID, step)
    expect(maybe(w.root, ID, 'rulings.md')).toBe(ruling)
  }
})

test('a plan retried at step 1 is briefed from the ask alone', async () => {
  const w = mine()
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, asks('is the comment part of this change?')))
  put(w.root, ID, 'refusal.md', STOPPED)

  afresh(w.root, ID, retry(w.db, plan(w.db, ID)))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))
  expect(packets[0]?.prompt).not.toContain('# Refused')
  expect(packets[0]?.prompt).not.toContain('lane is off')
  expect(shape(briefOf(w), askOf(w), srcDir(w.root, ID))).toBeNull()
})

const lastTranscript = (w: World): string =>
  runRows(w.db).filter((r) => r.plan === ID && r.step === 1).at(-1)?.transcript_path ?? ''

async function questioned(): Promise<World> {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, asks('which greeting?')))
  return w
}

test('a returned question re-briefs with its files against main', async () => {
  const w = await questioned()
  const packets: Packet[] = []
  const read = (path: string): string => JSON.stringify({ type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: join(srcDir(w.root, ID), path) } }] } })
  writeFileSync(lastTranscript(w), `${read('src/hello.ts')}\n${read('src/next.ts')}\n`)
  moveMain(w.root, 'src/next.ts')
  unhold(w.db, w.root, ID, 'ceo')

  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))
  expect(packets[0]?.prompt).toContain('# Your last question\n\nwhich greeting?\n')
  expect(packets[0]?.prompt).toContain('# Files you opened last time\n\n- src/hello.ts — unchanged\n- src/next.ts — changed on main since\n')
})

test('a question with no transcript re-briefs from the ask alone', async () => {
  const w = await questioned()
  const packets: Packet[] = []
  rmSync(lastTranscript(w))
  unhold(w.db, w.root, ID, 'ceo')

  expect((await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p))))[0]).toMatchObject({ step: 1, outcome: 'pass' })
  expect(packets[0]?.prompt).not.toContain('\n# Your last question\n')
})

test('a re-brief after a step 1 retry replaces the file list', async () => {
  const w = mine()
  for (let at = 0; at < 2; at += 1) await tick(w.db, w.root, stub(CARRIED))
  expect(listed(w)).toEqual(['src/hello.ts'])
  const first = briefOf(w)
  requeue(w.db, ID, 1)
  needsCeo(w.db, plan(w.db, ID))
  drop(w.root, ID, 'issue.md')
  afresh(w.root, ID, retry(w.db, plan(w.db, ID)))

  const second = swap(swap(first, '## Files', ['- src/bye.ts (new)']), '## Tests', ['- src/bye.ts — a call with no name is refused'])
  const fired = (await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, second)))[0]
  expect(fired).toMatchObject({ step: 1, outcome: 'pass' })
  expect(fired).not.toMatchObject({ note: 'the brief stands' })
  expect(listed(w)).toEqual(['src/bye.ts'])
})

test('a pre-brief-seat plan moves its raw issue to the ask', async () => {
  const w = mine()
  const raw = move(w.root, ID, 'ask.md', 'issue.md')
  await tick(w.db, w.root, stub(CARRIED))
  expect(titleOf(w.root, ID)).toBe('let an internal plan run')

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass' })
  expect(maybe(w.root, ID, 'ask.md')).toBe(raw)
  expect(shape(briefOf(w), raw, srcDir(w.root, ID))).toBeNull()
})

/** A world whose ten reads are unspent, ticked through step 0 to the tick that passes step 1. */
async function unread(): Promise<World> {
  const w = mine()
  reads(w.db, 10)
  await tick(w.db, w.root, stub(CARRIED))
  return w
}

test('the first brief waits on the coo and spends one read', async () => {
  const w = await unread()

  expect((await tick(w.db, w.root, stub(CARRIED)))[0])
    .toMatchObject({ step: 1, outcome: 'pass', state: 'blocked_on_ceo' })
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'blocked_on_ceo' })
  expect(left(w)).toBe('9')
  expect(await tick(w.db, w.root, stub(CARRIED))).toEqual([])
})

test('released, the plan queues at step 2 and the builder fires', async () => {
  const w = await unread()
  await tick(w.db, w.root, stub(CARRIED))

  release(w.db, ID, 'coo')
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'queued' })
  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 2, name: 'build', outcome: 'pass' })
})

test('cf return requeues only a blocked or halted plan', async () => {
  const w = await unread()
  await tick(w.db, w.root, stub(CARRIED))

  expect(returnToLane(w.db, ID)).toBe(2)
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'queued' })
  const before = hands(w)
  const into = [
    ['queued', () => { requeue(w.db, ID, 2) }],
    ['running', () => { advance(w.db, plan(w.db, ID), 2) }],
    ['done', () => { end(w.db, ID, 'done') }],
    ['refused', () => { end(w.db, ID, 'refused') }],
  ] as const
  for (const [state, enter] of into) {
    enter()
    expect(() => { returnToLane(w.db, ID) }).toThrow(/plan 2 is neither blocked on the ceo nor halted/)
    expect(plan(w.db, ID)).toMatchObject({ step: 2, state })
  }
  expect(hands(w)).toEqual(before)
  end(w.db, ID, 'halted', 'w')
  returnToLane(w.db, ID)
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'queued' })
})

test('release refuses a plan parked at step 1 and moves no row', async () => {
  const w = await unread()
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, undefined, asks('is the comment part of this change?')))
  expect(plan(w.db, ID)).toMatchObject({ step: 1, state: 'blocked_on_ceo' })

  expect(() => { release(w.db, ID, 'coo') }).toThrow(/plan 2 is not a brief/)
  expect(plan(w.db, ID)).toMatchObject({ step: 1, state: 'blocked_on_ceo' })
  expect(left(w)).toBe('10')
  expect(hands(w)).toEqual([])
})

test('release, return, retry and priority each log who did it', async () => {
  const w = await unread()
  await tick(w.db, w.root, stub(CARRIED))
  const park = (): void => { needsCeo(w.db, plan(w.db, ID)) }

  release(w.db, ID, 'coo')
  park()
  returnToLane(w.db, ID, 'ceo')
  park()
  retried(w.db, ID, 'ceo')
  priority(w.db, ID, 3, { actor: 'ceo', why: 'w' })
  expect(hands(w)).toEqual([
    { kind: 'release', actor: 'coo', outcome: 'pass' },
    { kind: 'return', actor: 'ceo', outcome: 'pass' },
    { kind: 'retry', actor: 'ceo', outcome: 'pass' },
    { kind: 'priority', actor: 'ceo', outcome: 'pass' },
  ])
})

test('refused retry or priority, or no actor, writes no event', () => {
  const w = mine()

  expect(() => retried(w.db, ID, 'ceo')).toThrow(/plan 2 is queued, not blocked/)
  expect(() => { priority(w.db, ID, 10, { actor: 'ceo', why: 'w' }) }).toThrow(/cf priority takes P0 to P9/)
  priority(w.db, ID, 3)
  expect(hands(w)).toEqual([])
})

test('with reads spent, step 1 passes and the builder fires next', async () => {
  const w = mine()
  await tick(w.db, w.root, stub(CARRIED))

  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass', state: 'running' })
  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 2, outcome: 'pass' })
  expect(left(w)).toBe('0')
})

test('a rewind onto a standing brief holds and spends nothing', async () => {
  const w = mine()
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED))
  reads(w.db, 10)
  advance(w.db, plan(w.db, ID), 1)

  expect((await tick(w.db, w.root, stub(CARRIED)))[0])
    .toMatchObject({ step: 1, note: 'the brief stands', state: 'running' })
  expect(plan(w.db, ID)).toMatchObject({ step: 2, state: 'running' })
  expect(left(w)).toBe('10')
})

test('an external plan walks step 1 only after cf approve target', async () => {
  const w = world()
  await tick(w.db, w.root, stub(CARRIED))
  expect(blocked(w.db, plan(w.db, 1))).toBe('target_approval')
  expect(await tick(w.db, w.root, stub(CARRIED))).toEqual([])
  expect(runRows(w.db)).toEqual([])

  approve(w.db, w.target)
  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ step: 1, outcome: 'pass' })
  expect(runRows(w.db).find((r) => r.step === 1)?.seat).toBe('brief_writer')
})

test('only brief.ts reads ## Files, and the shape check uses it', () => {
  const readers = walk(repo, (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((f) => relative(repo, f))
    // A live checkout carries `.cf/work/*/src`, each a copy of this tree rather than a second reader in it.
    .filter((f) => !f.startsWith('.cf/') && !f.includes('/tests/') && readFileSync(join(repo, f), 'utf8').includes('## Files'))
  // handout.ts and seat.ts name the section in the brief writer's packet text, split.ts writes it into an assembled parent's issue, mend.ts drops a `(new)` from a path files() lists there, relayed.ts heads a part's ask with the parent brief's files, and none parses it.
  expect(readers.sort()).toEqual(['sequencer/brief.ts', 'sequencer/handout.ts', 'sequencer/mend.ts', 'sequencer/relayed.ts', 'sequencer/seat.ts', 'sequencer/split.ts'])

  const brief = fixture('absent-file.md')
  expect(files(brief).map((f) => f.path)).toEqual([shape(brief, ask, repo)?.span])
})

test('a Files row naming several paths lists each once', () => {
  const brief = ['# t', '', '## Files', '', '- `a/b.rb:197`', '- Tests: `x/y_test.rb:187`, `x/z_spec.lua:149` and `a/b.rb`',
    '- `Store::TTL` moves to `c/d.rb` (new)', '', '## Out of scope', ''].join('\n')
  expect(files(brief)).toEqual([
    { path: 'a/b.rb', is_new: false }, { path: 'x/y_test.rb', is_new: false },
    { path: 'x/z_spec.lua', is_new: false }, { path: 'c/d.rb', is_new: true },
  ])
})

test('a path quoted before its own (new) row is new', () => {
  const brief = ['# t', '', '## Files', '', '- `package.json:11` (adds `test/solana-skill.test.ts` to the `test` script)',
    '- `test/solana-skill.test.ts` (new)', '', '## Out of scope', ''].join('\n')
  expect(files(brief)).toEqual([{ path: 'package.json', is_new: false }, { path: 'test/solana-skill.test.ts', is_new: true }])
})

test('a (new) marks the path before it, not the lead', () => {
  expect(files(plus('- `package.json:11` adds `test/x.test.ts` (new) to the script')))
    .toEqual([{ path: 'package.json', is_new: false }, { path: 'test/x.test.ts', is_new: true }])
})

test('a (deleted) marks the path before it, not the lead', () => {
  for (const row of ['- `templates/bench.ts` (deleted)', '- templates/bench.ts (deleted)']) {
    expect(files(plus(row))).toStrictEqual([{ path: 'templates/bench.ts', is_new: false, deleted: true }])
  }
  expect(files(plus('- bin/cf (deleted)'))).toStrictEqual([{ path: 'bin/cf', is_new: false, deleted: true }])
  expect(files(plus('- `package.json:11` drops `test/x.test.ts` (deleted) from the script')))
    .toStrictEqual([{ path: 'package.json', is_new: false }, { path: 'test/x.test.ts', is_new: false, deleted: true }])
})

test('a path listed twice is new if either row marks it', () => {
  for (const rows of [['- `a/b.ts` (new)', '- `a/b.ts`'], ['- `a/b.ts`', '- `a/b.ts` (new)']]) {
    expect(files(['# t', '', '## Files', '', ...rows, '', '## Out of scope', ''].join('\n'))).toEqual([{ path: 'a/b.ts', is_new: true }])
  }
})

test('references: Must not break lines outside the changed files', () => {
  const brief = ['# t', '', '## Must not break', '', '- empty RPC URL is unset (`python/src/solana_pay_kit/config.py:12`)',
    '- booleans stay `true`/`false` (`ruby/lib/pay_kit/config.rb:40`)', '', '## Files', '', '- `ruby/lib/pay_kit/config.rb:259`', ''].join('\n')
  expect(references(brief)).toEqual([{ path: 'python/src/solana_pay_kit/config.py', line: 12 }])
})

test('a test named only under ## Tests is writable', () => {
  const brief = ['# t', '', '## Files', '', '- `ruby/lib/pay_kit/config.rb:259`', '', '## Tests', '',
    '- `ruby/test/pay_kit/config_test.rb` — D1', '- `ruby/test/pay_kit/config_test.rb` — D2', '', '## Out of scope', ''].join('\n')
  expect(writable(brief)).toEqual([
    { path: 'ruby/lib/pay_kit/config.rb', is_new: false }, { path: 'ruby/test/pay_kit/config_test.rb', is_new: true },
  ])
})

test('a folder row under ## Files is refused', () => {
  expect(on(swap(brief, '## Files', ['- sequencer/brief.ts', '- sequencer/tests/ — the tests'])))
    .toMatchObject({ span: '- sequencer/tests/ — the tests', reason: holding('names no file') })
  expect(on(swap(brief, '## Files', ['- sequencer/brief.ts', '- sequencer/tests — the tests'])))
    .toMatchObject({ span: 'sequencer/tests', reason: 'sequencer/tests is a folder; list each file, not the folder' })
})

const measuring = `${ask}\n**Measure:** count the refusals\n`

const NONE = '- none: measure only; answer.md is posted on the issue, not committed'

const FOLDER = { span: NONE, reason: 'this ## Files row names no file; list each file, not the folder' }

test('a lone none: Files row passes on a measure-only ask', () => {
  expect(shape(swap(brief, '## Files', [NONE]), measuring, repo)).toBeNull()
})

test('a lone none: Files row is refused without a Measure line', () => {
  expect(on(swap(brief, '## Files', [NONE]))).toMatchObject(FOLDER)
})

test('a none: Files row beside a file is refused when measuring', () => {
  expect(shape(swap(brief, '## Files', ['- sequencer/brief.ts', NONE]), measuring, repo)).toMatchObject(FOLDER)
})

test('D2: a root dotfile Files row is not refused as a folder', () => {
  expect(on(swap(brief, '## Files', ['- sequencer/brief.ts', '- `.gitignore`: `build/`.']))?.reason ?? '')
    .not.toContain('names no file')
})

test('a gradlew (new) Files row is not refused as a folder', () => {
  expect(on(swap(brief, '## Files', ['- sequencer/brief.ts', '- gradlew (new) — vendored, mode 100755']))?.reason ?? '')
    .not.toContain('names no file')
})

const PLUS = 'Sources/App/DashboardSource+Runs.swift'

const plus = (row: string): string => ['# t', '', '## Files', '', row, '', '## Out of scope', ''].join('\n')

test('a Files row with a + path yields it, backticked or bare', () => {
  for (const row of [`- \`${PLUS}:27\``, `- ${PLUS}:27 — the WHERE`]) {
    expect(files(plus(row))).toEqual([{ path: PLUS, is_new: false }])
  }
})

test('D1: a Files row yields a root dotfile, not the folder after', () => {
  expect(files(plus('- `.gitignore` (new): `build/`.'))).toEqual([{ path: '.gitignore', is_new: true }])
})

test('D1: a Files row skips a backticked ./ import specifier', () => {
  expect(files(plus('- sequencer/index.ts:9 — import from `./coolite.ts`'))).toEqual([{ path: 'sequencer/index.ts', is_new: false }])
})

test('D2: a Files row skips a backticked ../ import specifier', () => {
  expect(files(plus('- sequencer/ready.ts — reads `../reviews/verdict.ts`'))).toEqual([{ path: 'sequencer/ready.ts', is_new: false }])
})

test('D3: a Files row still yields a backticked root path', () => {
  expect(files(plus('- `sequencer/coolite.ts`'))).toEqual([{ path: 'sequencer/coolite.ts', is_new: false }])
})

test('a Files row yields a path with no extension, slashed or not', () => {
  expect(files(plus('- gradlew (new) — vendored, mode 100755'))).toEqual([{ path: 'gradlew', is_new: true }])
  expect(files(plus('- `android/gradlew`'))).toEqual([{ path: 'android/gradlew', is_new: false }])
  expect(files(plus('- Makefile:12 — the target'))).toEqual([{ path: 'Makefile', is_new: false }])
})

test('a path quoted in a Files row description is prose', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prose-'))
  git(dir, ['init', '-q'])
  writeFileSync(join(dir, 'README.md'), '')
  const at = (row: string): Refused | null =>
    shape(swap(swap(brief, '## Files', [row]), '## Files to read', ['- README.md — read']), ask, dir)
  const line = '- README.md:9 — one new line … in `data/holdbacks.json` into the board file'
  expect(files(plus(line))).toEqual([{ path: 'README.md', is_new: false }])
  expect(at(line)).toBeNull()
  for (const row of ['- README.md, `data/holdbacks.json` — the board', '- data/holdbacks.json — the board']) {
    expect(at(row)).toMatchObject({ span: 'data/holdbacks.json', reason: holding('data/holdbacks.json is not in the checkout') })
  }
})

test('a (new) after a prose path does not mark the lead', () => {
  expect(files(plus('- `a/b.ts` — writes `c/d.ts` (new)'))).toEqual([{ path: 'a/b.ts', is_new: false }])
})

const SKY = [{ path: '.gitmodules', is_new: true }, { path: 'site/sky-ui', is_new: true }]

const rows = (...lines: string[]): string => ['# t', '', '## Files', '', ...lines, '', '## Out of scope', ''].join('\n')

test('a Files row yields a submodule path beside .gitmodules', () => {
  expect(files(rows('- `.gitmodules` (new) and `site/sky-ui` (new)'))).toEqual(SKY)
  expect(files(rows('- `.gitmodules` (new)', '- `site/sky-ui` (new)'))).toEqual(SKY)
  expect(files(rows('- `.gitmodules` (new)', '- site/sky-ui (new) — the submodule'))).toEqual(SKY)
})

test('a submodule path needs a root .gitmodules and a clean shape', () => {
  expect(files(rows('- `site/sky-ui` (new)'))).toEqual([{ path: 'site/sky-ui', is_new: true }])
  expect(files(rows('- `python/.gitmodules`', '- `site/sky-ui` (new)')))
    .toEqual([{ path: 'python/.gitmodules', is_new: false }, { path: 'site/sky-ui', is_new: true }])
  expect(files(rows('- `.gitmodules`: `site/sky-ui/`, `site/../x`, `./x`, `sky`', '- site/sky-ui/ — the folder')))
    .toEqual([{ path: '.gitmodules', is_new: false }])
})

test('a submodule Files row beside .gitmodules is not a folder', () => {
  expect(on(swap(brief, '## Files', ['- `.gitmodules` (new)', '- `site/sky-ui` (new)']))?.reason ?? '').not.toContain('names no file')
  expect(on(swap(brief, '## Files', ['- `.gitmodules` (new)', '- sequencer/tests/ — the tests'])))
    .toMatchObject({ span: '- sequencer/tests/ — the tests', reason: 'this ## Files row names no file; list each file, not the folder' })
})

const linkers = ['git submodule add https://github.com/caliperforge/sky-ui.git site/sky-ui', 'git submodule update --init site/sky-ui']
  .map((command) => `${ask}\nRun \`${command}\`.\n`)
  .concat([`${ask}\nAdd the sky-ui submodule at site/sky-ui.\n`, `${ask}\nAdd sky-ui as a submodule at site/sky-ui via .gitmodules.\n`])

const linking = (adding: string, ...lines: string[]): Refused | null => shape(swap(brief, '## Files', lines), adding, repo)

test('a submodule the ask adds is refused off its own Files row', () => {
  for (const adding of linkers) {
    expect(linking(adding, '- .gitmodules (new), with the gitlink site/sky-ui at 2f257aae7e2be7393e810234090a693c8e544587')).toEqual({
      span: 'site/sky-ui',
      reason: 'site/sky-ui is the submodule the ask adds; give it and .gitmodules each their own Files row',
    })
    expect(linking(adding, '- site/sky-ui (new)')?.span).toBe('.gitmodules')
  }
})

test('a submodule the ask adds passes on its own Files row', () => {
  for (const adding of linkers) expect(linking(adding, '- .gitmodules (new)', '- site/sky-ui (new)')).toBeNull()
})

test('.gitmodules with no submodule add is not refused', () => {
  expect(on(swap(brief, '## Files', ['- .gitmodules (new)']))).toBeNull()
})

test('a submodule the ask only reads is not refused', () => {
  expect(linking(`${ask}\nThe page reads sky-ui's tokens.\n`, '- .gitmodules (new)')).toBeNull()
})

test('a backticked + path keeps the line it points at', () => {
  expect(pointed(plus(`- \`${PLUS}:27\``))).toEqual([{ path: PLUS, line: 27 }])
})

test('a + path off the tree is refused on the whole path', () => {
  expect(on(swap(brief, '## Files', [`- \`${PLUS}:27\``])))
    .toMatchObject({ span: PLUS, reason: holding('not in the checkout') })
})

test('D4: estimate reads `Estimate:` under ## Approach, else null', () => {
  const at = (approach: string, after = ''): string => `# t\n\n## Approach\n\nx\n${approach}\n\n## Cases\n\n${after}\n`
  expect(estimate(at('Estimate: 1,300 lines'))).toBe(1300)
  expect(estimate(at('Estimate: ~420 lines'))).toBe(420)
  expect(estimate(at('no line'))).toBeNull()
  expect(estimate(at('no line', 'Estimate: 90 lines'))).toBeNull()
})

test('a brief without ## Settled facts is refused', () => {
  expect(on(brief.replace(/## Settled facts\n\n[^#]*/, ''))).toMatchObject({ span: '## Settled facts' })
})
