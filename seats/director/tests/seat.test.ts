import { appendFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { check } from '../../../cli/digests.ts'
import { listed, rules, seat } from '../../../runner/rules.ts'

const root = join(import.meta.dirname, '../../..')
const TODAY = '2026-10-04'

function copied(): string {
  const tree = mkdtempSync(join(tmpdir(), 'cf-director-'))
  for (const dir of ['rules', 'seats']) cpSync(join(root, dir), join(tree, dir), { recursive: true })
  cpSync(join(root, 'rules.seed.sql'), join(tree, 'rules.seed.sql'))
  return tree
}

test('D1: the manifest is the director seat', () => {
  expect(seat(root, 'director').manifest).toEqual({
    seat: 'director', model: 'claude-opus-5-5', effort: 'medium', tools: ['Read', 'Glob', 'Grep', 'Bash(cf look:*)'], write_paths: [],
  })
})

test('D2: the prompt is headed director', () => {
  expect(seat(root, 'director').prompt).toMatch(/^# director\n/)
})

test('D3: coo_lite is refused and director is listed', () => {
  expect(() => seat(root, 'coo_lite')).toThrow(/absent from rules\/roster\/coo_lite\.yaml/)
  const seats = listed(root).seats
  expect(seats).toContain('director')
  expect(seats).not.toContain('coo_lite')
})

test('D4: the digests hold and director is a card row', () => {
  expect(check(root, TODAY)).toEqual([])
  expect(rules(root).find((r) => r.id === 'director')).toMatchObject({ kind: 'card', path: 'rules/roster/director.yaml' })
})

test('D5: a drifted director prompt is refused', () => {
  const tree = copied()
  appendFileSync(join(tree, 'seats/director/prompt.md'), '\n')
  expect(() => seat(tree, 'director')).toThrow(/prompt does not match its digest/)
})

test('D6: a roster without the director digests is stale', () => {
  const tree = copied()
  writeFileSync(join(tree, 'rules/roster/director.yaml'), '')
  expect(check(tree, TODAY).map((s) => s.path)).toContain('rules/roster/director.yaml')
})

test('D7: director decides by default and names ask_coo', () => {
  const prompt = seat(root, 'director').prompt
  expect(prompt).toContain('## Decide by default')
  for (const n of [1, 2, 3, 4]) expect(prompt).toContain(`(${String(n)})`)
  expect(prompt).toContain('move: <rule | waive | return | widen | fix | close | file | research | ask_ceo | ask_coo | park>')
})

test('D5: a build cap stop names its four moves', () => {
  expect(seat(root, 'director').prompt.replace(/\n/g, ' ')).toContain(
    'Answer with exactly one of `rule` (name the root fix under `answer`), `waive` (accept the findings and send it round), `split` or `park`.')
})

test('D5: the fence carries the rule and waive block', () => {
  const prompt = seat(root, 'director').prompt
  for (const line of ['applies to: <plan, step, for rule and waive>', 'instruction: <one imperative sentence, for rule and waive>',
    "files: <paths in this job's tree, or none>", 'resume at: <the step, for rule, waive and file>',
    'verify: <the test or command that shows it is done>']) expect(prompt).toContain(`\n${line}\n`)
  expect(prompt.replace(/\n/g, ' ')).toContain('`applies to`, `instruction`, `files`, `resume at` and `verify` go with `rule` and `waive`')
  expect(prompt.replace(/\n/g, ' ')).toContain('`resume at` may also go with `file`: the step the job goes back to when the filed fix lands.')
})

test('D4: a brief writer question the ticket answers is rule', () => {
  expect(seat(root, 'director').prompt.replace(/\n {2}/g, ' ')).toContain(
    "A brief writer's question (a stop at step 1) that `ask.md` or `issue.md` answers is `rule`")
})

test('D4: a fix that fails twice goes to the COO', () => {
  const prompt = seat(root, 'director').prompt.replace(/\n {2}/g, ' ')
  expect(prompt).toContain('a second time it goes to the COO')
  expect(prompt).not.toContain('a second time it goes to the CEO')
})

test('D1: three alike stops file one machine ticket', () => {
  expect(seat(root, 'director').prompt.replace(/\n {2}/g, ' ')).toContain(
    'Three jobs refused alike within a day file one machine ticket without you, and later ones wait on it.')
})

test('D3: widen frees over_cap only', () => {
  expect(seat(root, 'director').prompt.replace(/\n {2}/g, ' ')).toContain('It frees an `over_cap` wait only: a `lane_over_cap` wait '
    + 'is the lane cap (`lanes.dial`, the band, the ceiling), which widen cannot free.')
})

test('D5: research names Suite and Output goes to the fetcher', () => {
  const prompt = seat(root, 'director').prompt.replace(/\n {2}/g, ' ')
  expect(prompt).toContain('Add `**Suite:** <plan id>` when the measurer needs')
  expect(prompt).toContain('Add `**Measure:**` when the job measures and `**Output:** ~/cf_work/<id>/` when it fetches: '
    + 'with no Measure line, the Output line sends it to the fetcher.')
  expect(prompt).toContain('and no builder run yet, or one whose run changed no file; never a job the measurer sent back for a build.')
  expect(prompt).toContain('On a research-lane job whose answer needs a run the researcher cannot make, '
    + 'the same answer with a Measure line sends it to the measurer.')
})

test('a fold ruling with an open pr names the fork head', () => {
  const prompt = seat(root, 'director').prompt.replace(/\n {2}/g, ' ')
  expect(prompt).toContain('on a plan with an open pull request: the fold is one commit over the head its fork branch shows '
    + '(`cf look gh <fork> ref <branch>`), never over `base.sha`. Only a branch the fork does not hold yet is one commit over `base.sha`.')
})

test('D8: orchestrator is refused, unlisted and unseeded', () => {
  expect(() => seat(root, 'orchestrator')).toThrow(/absent from rules\/roster\/orchestrator\.yaml/)
  const ids = rules(root).map((r) => r.id)
  const seed = readFileSync(join(root, 'rules.seed.sql'), 'utf8')
  for (const gone of ['orchestrator', 'coo_lite']) {
    expect(listed(root).seats).not.toContain(gone)
    expect(ids).not.toContain(gone)
    expect(seed).not.toContain(`('${gone}',`)
  }
})
