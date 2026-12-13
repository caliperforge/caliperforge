import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { migrate, open } from '../../store/index.ts'
import { planById } from '../../store/plans.ts'
import { undone } from '../../rails/completion-audit/index.ts'
import { byHand, returned } from '../reroute.ts'
import { kernel } from '../steps.ts'
import { committed, git, headSha, maybe, put, srcDir } from '../workspace.ts'

const repo = join(import.meta.dirname, '../..')
const ASK = 'the ask\n'
const ISSUE = '# Issue\n\nthe brief\n'
const REFUSAL = 'step 3 rails refused\n'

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

const row = (id: string, status: string): string => `  - id: ${id}\n    status: ${status}\n`
const handback = (home: string, ...rows: string[]): void => void put(home, 7, 'step-2.handback.md', `---\ndone:\n${rows.join('')}---\n`)
const CANNOT = [row('D1', 'cannot-be-done'), row('D2', 'cannot-be-done')]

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

const HELD = { outcome: 'needs_ceo', spans: ['hand-run'] }

test('a 0-line hand-run brief stays held', () => {
  expect(byHand('brief_writer', '## Approach\n\nEstimate: 0 lines\n\n## Files\n\n- src/hello.ts\n')).toEqual({ ...HELD,
    note: 'brief_writer: hand-run brief: it estimates 0 lines, so a person runs it; held until hand-run briefs have their own route' })
})

const copying = (...rows: string[]): string =>
  `## Approach\n\nEstimate: 0 lines\n\n## Files\n\n${rows.map((r) => `- ${r} (new)\n`).join('')}\n## Vendored\n\n- \`fixtures-free/a.json\` — ~/cf_work/1/a.json\n`

test('a 0-line brief that copies files and adds a test is built', () => {
  expect(byHand('brief_writer', copying('fixtures-free/a.json', 'src/hello.test.ts'))).toBeNull()
})

test('a 0-line brief that only copies files stays held', () => {
  expect(byHand('brief_writer', copying('fixtures-free/a.json'))).toMatchObject(HELD)
})

test('a 0-line copy brief naming an unvendored source stays held', () => {
  const brief = copying('fixtures-free/a.json', 'src/hello.test.ts', 'src/hello.ts')
  expect(byHand('brief_writer', brief)).toMatchObject(HELD)
})
