import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { logged } from '../../store/events.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { pipeNamed, planById } from '../../store/plans.ts'
import { question } from '../../templates/research.ts'
import { rig } from '../../templates/rig.ts'
import { undone } from '../../rails/completion-audit/index.ts'
import { byHand, rerouted, returned, UNBUILT, unresearchable, WHY } from '../reroute.ts'
import { kernel } from '../steps.ts'
import { committed, diffOf, git, headSha, maybe, planDir, put, srcDir } from '../workspace.ts'

const repo = join(import.meta.dirname, '../..')
const ASK = 'the ask\n'
const ISSUE = '# Issue\n\nthe brief\n'
const REFUSAL = 'step 3 rails refused\n'
const ANSWER = `**Question:** how long does a tick take?
**Would be wrong if:** a tick logs no time
**Done when:** the time is measured
**Measure:** time one tick`

function built() {
  const db = open(':memory:')
  migrate(db, join(repo, 'schema'))
  db.exec(readFileSync(join(repo, 'runner/tests/fixtures/waiting.sql'), 'utf8'))
  db.exec("UPDATE plans SET state = 'blocked_on_ceo', wait_reason = NULL WHERE id = 7")
  const home = mkdtempSync(join(tmpdir(), 'cf-reroute-'))
  put(home, 7, 'ask.md', ASK)
  put(home, 7, 'issue.md', ISSUE)
  put(home, 7, 'refusal.md', REFUSAL)
  return { db, home }
}

function cut(home: string): string {
  const src = srcDir(home, 7)
  writeFileSync(join(src, 'index.ts'), 'export {}\n')
  git(src, ['init', '-q', '-b', 'main'])
  git(src, ['add', '-A'])
  git(src, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', 'commit', '-q', '-m', 'base'])
  put(home, 7, 'base.sha', `${headSha(src)}\n`)
  return src
}

test('an empty-diff build moves to the research lane', () => {
  const { db, home } = built()
  cut(home)
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect([existsSync(join(planDir(home, 7), 'src/.git')), maybe(home, 7, 'base.sha')]).toEqual([false, null])
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', pipe_id: pipeNamed(db, 'research')?.id, step: 0 })
  expect(maybe(home, 7, 'ask.md')).toBe(`${ASK}\n## Answer from the director (${new Date().toISOString().slice(0, 10)})\n\n${ANSWER}\n`)
  expect(maybe(home, 7, 'ask.md')).toContain('**Measure:**')
  expect(['refusal.md', 'issue.md', 'refusal.prev.md', 'issue.prev.md'].map((name) => maybe(home, 7, name))).toEqual([null, null, REFUSAL, ISSUE])
  expect(question(home, planById(db, 7)).outcome).toBe('pass')
})

test('a prose Output in the answer still moves to research', () => {
  const { db, home } = built()
  expect(rerouted(db, home, planById(db, 7), `${ANSWER}\n**Output:** the table on this issue.`)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', step: 0 })
})

test('a research plan stopped at check moves back to step 0', () => {
  const { db, home } = built()
  db.exec("UPDATE plans SET template = 'research', lane = 'research', step = 2 WHERE id = 7")
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', step: 0 })
  expect(maybe(home, 7, 'ask.md')).toBe(`${ASK}\n## Answer from the director (${new Date().toISOString().slice(0, 10)})\n\n${ANSWER}\n`)
  expect([maybe(home, 7, 'refusal.md'), maybe(home, 7, 'refusal.prev.md')]).toEqual([null, REFUSAL])
  expect(question(home, planById(db, 7)).outcome).toBe('pass')
})

const RIGGED = `${ASK}**Measure:** time the cold start of caliperforge/fuzz-rig\n`

const sentBack = (db: Db, home: string, message: string, why = 'it reads the built binary'): void => {
  put(home, 7, 'ask.md', `${maybe(home, 7, 'ask.md') ?? ''}\n${WHY}\n\n${why}\n`)
  logged(db, { plan: 7, kind: 'return', actor: 'tick', outcome: 'pass', message: `research → machine: ${message}`, pointer: null, run: null })
}

test('a fuzz-rig send-back with no clone moves to research', () => {
  const { db, home } = built()
  put(home, 7, 'ask.md', RIGGED)
  sentBack(db, home, UNBUILT)
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', step: 0 })
})

test('a fuzz-rig send-back from its clone is refused', () => {
  const { db, home } = built()
  put(home, 7, 'ask.md', RIGGED)
  sentBack(db, home, `${UNBUILT} in ${rig(RIGGED, planById(db, 7)) ?? ''}`)
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(false)
  expect(unresearchable(db, home, planById(db, 7))).toBe('the measurer sent it back for a build')
})

test('a plain send-back on an ask off fuzz-rig is refused', () => {
  const { db, home } = built()
  sentBack(db, home, UNBUILT)
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(false)
})

test('a reasonless send-back moves', () => {
  const { db, home } = built()
  sentBack(db, home, UNBUILT, '')
  expect(unresearchable(db, home, planById(db, 7))).toBeNull()
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', step: 0 })
})

const row = (id: string, status: string, pointer = ''): string => `  - id: ${id}\n    status: ${status}\n${pointer === '' ? '' : `    pointer: ${pointer}\n`}`
const handback = (home: string, ...rows: string[]): void => void put(home, 7, 'step-2.handback.md', `---\ndone:\n${rows.join('')}---\n`)
const CANNOT = [row('D1', 'cannot-be-done'), row('D2', 'cannot-be-done')]

test('a send-back handed back all cannot-be-done moves', () => {
  const { db, home } = built()
  sentBack(db, home, UNBUILT)
  handback(home, ...CANNOT)
  expect(unresearchable(db, home, planById(db, 7))).toBeNull()
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', step: 0 })
})

test('a diff of only a done .gitignore row moves', () => {
  const { db, home } = built()
  sentBack(db, home, UNBUILT)
  writeFileSync(join(srcDir(home, 7), 'a.ts'), 'export const a = 1\n')
  handback(home, row('D1', 'cannot-be-done'), row('D2', 'done', '.gitignore:1'))
  expect(unresearchable(db, home, planById(db, 7))).toBeNull()
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', step: 0 })
})

test('a send-back with a done source row is refused', () => {
  const { db, home } = built()
  sentBack(db, home, UNBUILT)
  handback(home, row('D1', 'cannot-be-done'), row('D2', 'done', 'src/a.ts:1'))
  const before = planById(db, 7)
  expect(rerouted(db, home, before, ANSWER)).toBe(false)
  expect(planById(db, 7)).toEqual(before)
  expect(unresearchable(db, home, before)).toBe('the measurer sent it back for a build')
})

test('a build with a diff is not moved to research', () => {
  const { db, home } = built()
  writeFileSync(join(srcDir(home, 7), 'a.ts'), 'export const a = 1\n')
  for (const refusal of [REFUSAL, 'step 3 rails refused by pre_review\n\ncompletion-audit: brief-wrong: the brief names no file\n']) {
    put(home, 7, 'refusal.md', refusal)
    const before = planById(db, 7)
    expect(unresearchable(db, home, before)).toBe('its builder already changed files')
    expect(rerouted(db, home, before, ANSWER)).toBe(false)
    expect(planById(db, 7)).toEqual(before)
    expect([maybe(home, 7, 'ask.md'), maybe(home, 7, 'issue.md')]).toEqual([ASK, ISSUE])
  }
})

test('a cannot-be-done build moves with its diff committed', () => {
  const { db, home } = built()
  const src = cut(home)
  writeFileSync(join(src, 'a.ts'), 'export const a = 1\n')
  put(home, 7, 'refusal.md', 'step 3 rails refused by pre_review\n\ncompletion-audit: cannot-be-done: D1, D2\n\nspans:\n  - D1\n  - D2\n')
  handback(home, row('D1', 'cannot-be-done'), row('D2', 'done', 'src/a.ts:1'))
  expect(unresearchable(db, home, planById(db, 7))).toBeNull()
  expect(rerouted(db, home, planById(db, 7), ANSWER)).toBe(true)
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research', step: 0 })
  expect([git(src, ['show', 'HEAD:a.ts']), git(src, ['status', '--porcelain'])]).toEqual(['export const a = 1\n', ''])
  expect(diffOf(home, 7)).toContain('+++ b/a.ts')
})

const MEASURED = 'D1 holds: the probe measured it.\n\n## Would be wrong if\n\nD2 fails.\n\n## Still unknown\n\nnone'

const measuring = (commit: boolean) => {
  const { db, home } = built()
  const src = cut(home)
  db.exec("UPDATE plans SET template = 'research', lane = 'research', step = 4 WHERE id = 7")
  writeFileSync(join(src, 'a.ts'), 'export const a = 1\n')
  if (commit) committed(home, 7)
  handback(home, ...CANNOT)
  put(home, 7, 'issue.prev.md', ISSUE)
  put(home, 7, 'answer.md', MEASURED)
  return { db, home }
}

test('a measured answer returns a built plan to step 3', () => {
  const { db, home } = measuring(true)
  expect(kernel(db, home, planById(db, 7))).toEqual({ outcome: 'pass', spans: [], note: 'measured answer: back to the machine lane at step 3', rewind: 3 })
  expect(planById(db, 7)).toMatchObject({ template: 'pr_path', lane: 'machine' })
  const issue = maybe(home, 7, 'issue.md') ?? ''
  expect(issue).toBe(`${ISSUE}\n## Answer from the measurer (${new Date().toISOString().slice(0, 10)})\n\n${MEASURED}\n`)
  const fence = maybe(home, 7, 'step-2.handback.md') ?? ''
  expect(undone(fence, false, issue)).toMatchObject({ outcome: 'refuse', spans: ['D2'], message: 'cannot-be-done: D2' })
  expect(undone(fence, false, issue.replace('D1 holds', 'D1 and D2 hold')).outcome).toBe('pass')
})

test('a measured answer with nothing committed is not returned', () => {
  const { db, home } = measuring(false)
  expect(returned(db, home, planById(db, 7))).toBeNull()
})

const HAND_RUN = '## Approach\n\nEstimate: 0 lines\n\n## Files\n\n- src/hello.ts\n'
const LINES = `**Question:** how long does a tick take?
**Would be wrong if:** a tick logs no time
**Done when:** the time is measured
`
const HELD = { outcome: 'needs_ceo', spans: ['hand-run'] }

const laned = (lane: string, ask: string) => {
  const { db, home } = built()
  db.exec(`UPDATE plans SET lane = '${lane}' WHERE id = 7`)
  put(home, 7, 'ask.md', ask)
  return { db, home }
}

test('a research-lane hand-run brief with research lines moves', () => {
  const { db, home } = laned('research', LINES)
  expect(byHand(db, home, planById(db, 7), 'brief_writer', HAND_RUN))
    .toEqual({ outcome: 'pass', spans: [], note: 'brief_writer: research ask: sent to the research lane', rewind: 0 })
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research' })
})

test('a machine-lane hand-run brief with no Measure stays held', () => {
  const { db, home } = laned('machine', LINES)
  expect(byHand(db, home, planById(db, 7), 'brief_writer', HAND_RUN)).toMatchObject(HELD)
  expect(planById(db, 7).template).toBe('pr_path')
})

test('a machine-lane brief with a reasonless send-back moves', () => {
  const { db, home } = laned('machine', `${ANSWER}\n`)
  sentBack(db, home, UNBUILT, '')
  expect(byHand(db, home, planById(db, 7), 'brief_writer', HAND_RUN))
    .toEqual({ outcome: 'pass', spans: [], note: 'brief_writer: research ask: sent to the research lane', rewind: 0 })
  expect(planById(db, 7)).toMatchObject({ template: 'research', lane: 'research' })
})

test('a research-lane plan with a target stays held', () => {
  const { db, home } = laned('research', LINES)
  handback(home, ...CANNOT)
  const plan = { ...planById(db, 7), target_id: 1 }
  expect(unresearchable(db, home, plan)).toBe('it is not a pr_path or research job of ours')
  expect(byHand(db, home, plan, 'brief_writer', HAND_RUN)).toMatchObject(HELD)
})

test('a research-lane ask missing a research line stays held', () => {
  const { db, home } = laned('research', ASK)
  expect(byHand(db, home, planById(db, 7), 'brief_writer', HAND_RUN)).toMatchObject(HELD)
  expect(planById(db, 7).template).toBe('pr_path')
})

const copying = (...rows: string[]): string =>
  `## Approach\n\nEstimate: 0 lines\n\n## Files\n\n${rows.map((r) => `- ${r} (new)\n`).join('')}\n## Vendored\n\n- \`fixtures-free/a.json\` — ~/cf_work/1/a.json\n`

test('a 0-line brief that copies files and adds a test is built', () => {
  const { db, home } = laned('machine', LINES)
  expect(byHand(db, home, planById(db, 7), 'brief_writer', copying('fixtures-free/a.json', 'src/hello.test.ts'))).toBeNull()
  expect(planById(db, 7).template).toBe('pr_path')
})

test('a 0-line brief that only copies files stays held', () => {
  const { db, home } = laned('machine', LINES)
  expect(byHand(db, home, planById(db, 7), 'brief_writer', copying('fixtures-free/a.json'))).toMatchObject(HELD)
})

test('a 0-line copy brief naming an unvendored source stays held', () => {
  const { db, home } = laned('machine', LINES)
  const brief = copying('fixtures-free/a.json', 'src/hello.test.ts', 'src/hello.ts')
  expect(byHand(db, home, planById(db, 7), 'brief_writer', brief)).toMatchObject(HELD)
})
