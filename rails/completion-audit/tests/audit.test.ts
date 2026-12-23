import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../../checks/sqlite.ts'
import { planRow } from '../../../runner/index.ts'
import { load } from '../../../runner/rules.ts'
import { verdictMessage } from '../../../store/trail.ts'
import { verdictRows } from '../../../store/verdict.ts'
import { audit, carried, record, undone } from '../index.ts'

const root = join(import.meta.dirname, '../../..')

function fixture(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
}

test('passes when every expected done-condition carries a pointer', () => {
  const verdict = audit(fixture('handback-carried.md'), ['D1', 'D2'])
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('refuses an expected done-condition the handback lacks', () => {
  const verdict = audit(fixture('handback-unpointed.md'), ['D1', 'D2', 'D3'])
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D2', 'D3'])
  expect(verdict.origin_kind).toBe('rail')
  expect(verdict.origin_ref).toBe('completion-audit')
})

const touching = (path: string): string => `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,2 @@\n x\n+y\n`

test('a one-line rebuild carries the rows its diff never touched', () => {
  const verdict = audit(fixture('handback-rebuilt.md'), ['D1', 'D2', 'D3', 'D4', 'D5'],
    fixture('handback-five.md'), touching('src/hello.ts'))
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
  expect(verdict.message).toContain('D2, D3, D4, D5')
})

test('refuses an id neither rebuild nor previous handback carries', () => {
  const verdict = audit(fixture('handback-rebuilt.md'), ['D1', 'D2', 'D6'],
    fixture('handback-five.md'), touching('src/hello.ts'))
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D6'])
})

test('refuses an absent id whose old pointer names a touched file', () => {
  const verdict = audit(fixture('handback-rebuilt.md'), ['D1', 'D2'],
    fixture('handback-five.md'), touching('src/greet.ts'))
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D2'])
})

test('refuses every expected done-condition when there is no fence', () => {
  const verdict = audit('Not logged in \u00b7 Please run /login', ['D1'])
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D1'])
})

test('reads the rows past a summary YAML cannot parse', () => {
  expect(audit(fixture('handback-colon.md'), ['D1', 'D2']).outcome).toBe('pass')
})

test('D1 passes a handback with --- rules above its fence', () => {
  expect(audit(fixture('handback-ruled.md'), ['D1', 'D2']).outcome).toBe('pass')
})

test('D2 reads only the closing fence', () => {
  const row = (id: string): string => `  - id: ${id}\n    status: done\n    pointer: a.ts:1\n`
  const verdict = audit(`---\ndone:\n${row('D1')}${row('D2')}---\n\n---\ndone:\n${row('D1')}---\n`, ['D1', 'D2'])
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D2'])
})

test('writes a verdicts row the store accepts', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const id = record(db, plan, audit(fixture('handback-unpointed.md'), ['D1', 'D2']), 0.01)
  expect(verdictRows(db, plan)).toMatchObject([{ id, gate: 'pre_review', kind: 'rail', outcome: 'refuse', rail_id: 'completion-audit',
    origin_kind: 'rail', origin_ref: 'completion-audit', tokens: 0 }])
  expect(verdictMessage(db, id)).toBe('D2 expected by the ticket, absent from the handback or carried with no pointer')
})

test('D1 undone refuses a handback with a Not done line', () => {
  const verdict = undone(fixture('handback-not-done.md'), false)
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['step-2.handback.md'])
  expect(verdict.message).toMatch(/^Not done: the 18:48 COO ruling .* kotlin-ci\.yml:23$/)
})

test('D2 undone refuses an unmoved diff after a new ruling', () => {
  const verdict = undone(fixture('handback-carried.md'), true)
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['rulings.md'])
})

test('D3 undone passes a carried handback', () => {
  expect(undone(fixture('handback-carried.md'), false).outcome).toBe('pass')
})

const WRONG = '---\ndone:\n  - id: D1\n    status: brief-wrong\n'

test('D1 audit refuses brief-wrong with no why', () => {
  for (const fence of [`${WRONG}---\n`, `${WRONG}    why: ' '\n---\n`]) {
    const verdict = audit(fence, ['D1'])
    expect(verdict.spans).toEqual(['step-2.handback.md'])
    expect(verdict.message).toBe('D1 is brief-wrong with no why: line')
  }
})

test('D2 undone refuses brief-wrong carrying its why', () => {
  const verdict = undone(`${WRONG}    why: the ask names a file that is not there\n---\n`, false)
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D1'])
  expect(verdict.message).toBe('brief-wrong: the ask names a file that is not there')
})

test('D3 undone passes brief-wrong with no why', () => {
  expect(undone(`${WRONG}---\n`, false).outcome).toBe('pass')
})

const cannot = (id: string): string => `---\ndone:\n  - id: D1\n    status: done\n    pointer: a.ts:1\n  - id: ${id}\n    status: cannot-be-done\n    pointer: a.ts:2\n---\n`

test('undone refuses a cannot-be-done D row and names it', () => {
  const verdict = undone(cannot('D2'), false)
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['D2'])
  expect(verdict.message).toBe('cannot-be-done: D2')
})

const ruling = (id: string): string => `# Ask\n\n- D2 the case\n\n## Answer from the director (2026-11-08)\n\n${id} is accepted as checked post-merge.\n`

test('undone passes a cannot-be-done row a ruling accepts', () => {
  expect(undone(cannot('D2'), false, ruling('D2')).outcome).toBe('pass')
})

test('undone refuses a cannot-be-done row no ruling names', () => {
  for (const issue of [ruling('D3'), '# Ask\n\n- D2 the case\n']) {
    const verdict = undone(cannot('D2'), false, issue)
    expect(verdict.spans).toEqual(['D2'])
    expect(verdict.message).toBe('cannot-be-done: D2')
  }
  const two = cannot('D2').replace('status: done', 'status: cannot-be-done')
  expect(undone(two, false, ruling('D2')).spans).toEqual(['D1'])
})

const measured = (lead: string): string => `# Ask\n\n## Answer from the measurer (2026-12-11)\n\n${lead}\n\n## Would be wrong if\n\nit fails.\n\n## Still unknown\n\nD2 on other hosts.\n`

test('undone reads the measurer answer lead only', () => {
  expect(undone(cannot('D2'), false, measured('D2 holds.')).outcome).toBe('pass')
  const verdict = undone(cannot('D2'), false, measured('D1 holds.'))
  expect([verdict.outcome, verdict.spans, verdict.message]).toEqual(['refuse', ['D2'], 'cannot-be-done: D2'])
})

test('undone passes a cannot-be-done G row', () => {
  expect(undone(cannot('G1'), false).outcome).toBe('pass')
})

test('a disputed finding row the director overruled passes', () => {
  for (const heading of ['## Answer from the director (2026-12-23)', '## Ruling']) {
    expect(audit(fixture('handback-disputed.md'), ['D1', 'G1'], '', '', `# Ask\n\n${heading}\n\nG1 is overruled.\n`).outcome).toBe('pass')
  }
  expect(audit(fixture('handback-disputed.md'), ['D1', 'G1'], '', '', '', 'G1 is overruled.').outcome).toBe('pass')
})

test('a disputed finding row nobody overruled is refused and named', () => {
  for (const issue of ['', ruling('G2'), '# Ask\n\n- G1 the finding\n']) {
    const verdict = audit(fixture('handback-disputed.md'), ['D1', 'G1'], '', '', issue)
    expect([verdict.outcome, verdict.spans, verdict.message]).toEqual(['refuse', ['G1'], 'G1 expected by the ticket, absent from the handback or carried with no pointer'])
  }
})

test('a disputed D row is refused under a ruling', () => {
  const verdict = audit(fixture('handback-disputed.md').replace('id: G1', 'id: D2'), ['D1', 'D2'], '', '', ruling('D2'))
  expect([verdict.outcome, verdict.spans]).toEqual(['refuse', ['D2']])
})

test('a disputed row with no pointer is refused', () => {
  const verdict = audit(fixture('handback-disputed.md').replace('    pointer: a.ts:2\n', ''), ['D1', 'G1'], '', '', ruling('G1'))
  expect([verdict.outcome, verdict.spans]).toEqual(['refuse', ['G1']])
})

test('undone passes a disputed row', () => {
  expect(undone(fixture('handback-disputed.md'), false).outcome).toBe('pass')
})

const ci = (pointer: string): string => `---\ndone:\n  - id: D1\n    status: ci\n${pointer}---\n`

test('a ci row at a workflow file passes audit and undone', () => {
  const fence = ci('    pointer: .github/workflows/keychain-307.yml\n')
  expect(audit(fence, ['D1']).outcome).toBe('pass')
  expect(undone(fence, false).outcome).toBe('pass')
  expect(undone(fence.replace('status: ci', 'status: cannot-be-done'), false).message).toBe('cannot-be-done: D1')
})

test('refuses a ci row with no pointer under .github/workflows', () => {
  for (const pointer of ['', "    pointer: ' '\n", '    pointer: src/a.ts:1\n']) {
    const verdict = audit(ci(pointer), ['D1'])
    expect(verdict.spans).toEqual(['D1'])
    expect(verdict.message).toBe('D1 expected by the ticket, absent from the handback or carried with no pointer')
  }
})

test('refuses, not throws, on a fence that is not a done envelope', () => {
  const fences = ['---\nstatus: partial\ndone: []\n---\n', '---\ndone:\n  - status: done\n---\n']
  for (const fence of fences) {
    const verdict = audit(fence, ['D1'])
    expect(verdict.outcome).toBe('refuse')
    expect(verdict.spans).toEqual(['D1'])
  }
})

test('refuses on the parse error when the fence yields no rows', () => {
  for (const fence of [fixture('handback-unparsed.md'), '---\n: : :\n---\n']) {
    const verdict = audit(fence, ['D1', 'D2'])
    expect(verdict.outcome).toBe('refuse')
    expect(verdict.spans).toEqual(['step-2.handback.md'])
    expect(verdict.message).toContain('not YAML')
  }
})

test('refuses a done: map or string list as a shape error', () => {
  for (const name of ['handback-map.md', 'handback-strings.md']) {
    const verdict = audit(fixture(name), ['D1', 'D2'])
    expect(verdict.outcome).toBe('refuse')
    expect(verdict.spans).toEqual(['step-2.handback.md'])
    expect(verdict.message).toBe('the done: rows are not in the standard shape (a list of id / status / pointer rows)')
  }
})

test('drops only the row whose status is off the list', () => {
  const row = (id: string, status: string, line: number): string => `  - id: ${id}\n    status: ${status}\n    pointer: a.ts:${String(line)}\n`
  const fence = `---\ndone:\n${row('D1', 'done', 1)}${row('D2', 'done', 2)}${row('D3', 'done', 3)}${row('G1', 'partial', 4)}---\n`
  expect(audit(fence, ['D1', 'D2', 'D3']).outcome).toBe('pass')
  const verdict = audit(fence, ['D1', 'D2', 'D3', 'G1'])
  expect([verdict.outcome, verdict.spans, verdict.message]).toEqual(['refuse', ['G1'], 'G1 expected by the ticket, absent from the handback or carried with no pointer'])
  const rows = carried(fence)
  expect(typeof rows === 'string' ? rows : [...rows.keys()]).toEqual(['D1', 'D2', 'D3'])
})

test('an unparsable previous handback carries and refuses nothing', () => {
  expect(audit(fixture('handback-carried.md'), ['D1', 'D2'], fixture('handback-unparsed.md'), '').outcome).toBe('pass')
})

test('D1 carried reads the done rows past a broken summary', () => {
  expect(carried(fixture('handback-colon.md'))).toEqual(new Map([
    ['D1', { id: 'D1', status: 'done', pointer: 'sequencer/tests/intake.test.ts:252' }],
    ['D2', { id: 'D2', status: 'done', pointer: 'sequencer/tests/intake.test.ts:263' }],
  ]))
})

test('D2 carried gives the parse error when no rows parse', () => {
  expect(typeof carried(fixture('handback-unparsed.md'))).toBe('string')
})
