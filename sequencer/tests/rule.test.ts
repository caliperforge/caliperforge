import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { Provider } from '../../providers/kind.ts'
import { refuse } from '../../runner/index.ts'
import { appliedOf } from '../../store/decisions.ts'
import { eventsOf } from '../../store/events.ts'
import { edit, filesOf, recorded, strays } from '../../store/files.ts'
import { migrate, open, type Db } from '../../store/index.ts'
import { amend } from '../../store/lanes.ts'
import { planById } from '../../store/plans.ts'
import type { Wire } from '../push.ts'
import { woke } from '../director.ts'
import { accepted, excusing, fenced, opened, owned, unexcused } from '../rule.ts'
import { fenceFor } from '../route.ts'
import { git, headSha, maybe, put, srcDir } from '../workspace.ts'

const repo = join(import.meta.dirname, '../..')
const now = new Date('2026-09-28T17:00:00.000Z')
const FIX = '---\nmove: fix\nwhy: the builder asked which helper to call\n---\n'
const ISSUE = '# hello\n\n**What:** add it.\n**Why:** asked.\n\n## Out of scope\n\n- the rest\n\n## Standing\n\n- no forced push\n'
const CARRIES = 'instruction: follow the ruling\nresume at: step 2'

function seeded(step: number) {
  const db = open(':memory:')
  migrate(db, join(repo, 'schema'))
  db.exec(readFileSync(join(repo, 'runner/tests/fixtures/waiting.sql'), 'utf8'))
  amend(db, 7, { state: 'blocked_on_ceo', wait_reason: null, step })
  if (step === 1) db.exec('UPDATE runs SET step = 1 WHERE plan = 7')
  db.exec(`INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at) VALUES
    ('director.apply', '1', 'ceo', 'ruling', 't', '2026-09-28'), ('fixer.mode', 'live', 'ceo', 'ruling', 't', '2026-09-28')`)
  const home = mkdtempSync(join(tmpdir(), 'cf-rule-'))
  for (const dir of ['rules', 'seats']) cpSync(join(repo, dir), join(home, dir), { recursive: true })
  put(home, 7, 'ask.md', 'the ask\n')
  put(home, 7, 'issue.md', ISSUE)
  put(home, 7, 'question.md', 'which helper do I call?\n')
  put(home, 7, 'step-4.verdict.md', '---\noutcome: refuse\nspans:\n  - x\n---\n')
  put(home, 7, 'base.sha', `${'a'.repeat(40)}\n`)
  writeFileSync(join(srcDir(home, 7), 'index.ts'), 'export {}\n')
  git(srcDir(home, 7), ['init', '-q'])
  git(srcDir(home, 7), ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', 'commit', '-q', '--allow-empty', '-m', 'built'])
  return { db, home }
}

function stub(fix: string, said = FIX): Provider {
  return {
    name: 'claude-agent-sdk',
    fire: (packet) => Promise.resolve({ text: basename(packet.transcript).startsWith('fixer') ? fix : said,
      transcript_path: packet.transcript, usage: { input: 10, cache: 0, output: 5 },
      seconds: 0, ended: 'completed', exit: 0, stop_reason: 'end_turn', denials: 0 }),
  }
}

const no = (): never => { throw new Error('not in this test') }
const wire: Wire = { send: no, open: no, close: no, runs: no, comment: no, review: no, merged: no, file: no }

const answered = (answer: string, then = 'return') => `---\ndid: nothing\nthen: ${then}\nwhy: the checkout answers it\nanswer: ${answer}\n---\n`

async function fixed(step: number, fix: string) {
  const { db, home } = seeded(step)
  const posted: string[] = []
  await woke(db, home, stub(fix), now, (t) => void posted.push(t), wire)
  const row = planById(db, 7)
  const applied = appliedOf(db, 7).map((applied) => ({ applied }))
  return { state: { state: row.state, step: row.step }, applied, posted, ask: maybe(home, 7, 'ask.md'), issue: maybe(home, 7, 'issue.md') }
}

test('D1 before a build the answer goes on ask.md, back to step 1', async () => {
  const got = await fixed(1, answered('call `bye()` from src/bye.ts'))
  expect(got.ask).toMatch(/^the ask\n\n## Answer from the fixer \(\d{4}-\d{2}-\d{2}\)\n\ncall `bye\(\)` from src\/bye.ts\n$/)
  expect(got.issue).toBe(ISSUE)
  expect(got.state).toEqual({ state: 'queued', step: 1 })
})

test('D2 after a build the answer sits above ## Standing; rebuilds', async () => {
  const got = await fixed(3, answered('call `bye()`'))
  expect(got.issue).toMatch(/\n- the rest\n\n## Answer from the fixer \(\d{4}-\d{2}-\d{2}\)\n\ncall `bye\(\)`\n\n## Standing\n\n- no forced push\n$/)
  expect(got.issue?.startsWith('# hello\n\n**What:** add it.\n**Why:** asked.\n')).toBe(true)
  expect(got.ask).toBe('the ask\n')
  expect(got.state).toMatchObject({ step: 2 })
})

test('D2 an answer naming another job folder is refused', async () => {
  const got = await fixed(3, answered('see .cf/work/354/ask.md'))
  expect(got.ask).toBe('the ask\n')
  expect(got.issue).toBe(ISSUE)
  expect(got.applied).toEqual([{ applied: 'escalated' }])
})

test('D2 an absolute path outside the root is written', async () => {
  const got = await fixed(1, answered('the key is in ~/secrets and (/etc/hosts)'))
  expect(got.ask).toContain('\n\nthe key is in ~/secrets and (/etc/hosts)\n')
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

test('D1 quoted code starting with / is written', async () => {
  const got = await fixed(3, answered('remove `/** a comment */` and `// note`'))
  expect(got.issue).toContain('\n\nremove `/** a comment */` and `// note`\n\n## Standing\n')
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

test('D2 an absolute path elsewhere is written', async () => {
  const got = await fixed(1, answered(`see ${homedir()}/notes/x.ts`))
  expect(got.ask).toContain(`\n\nsee ${homedir()}/notes/x.ts\n`)
  expect(got.issue).toBe(ISSUE)
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

test('an answer holding only a URL is written', async () => {
  const got = await fixed(1, answered('https://github.com/caliperforge/caliperforge/issues/139'))
  expect(got.ask).toContain('\n\nhttps://github.com/caliperforge/caliperforge/issues/139\n')
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

test('D4 a reply with no answer writes nothing; the plan returns', async () => {
  const got = await fixed(3, '---\ndid: nothing\nthen: return\nwhy: the question is answered\n---\n')
  expect(got.ask).toBe('the ask\n')
  expect(got.issue).toBe(ISSUE)
  expect(got.state).toEqual({ state: 'queued', step: 3 })
})

test('an elided path is written', async () => {
  const got = await fixed(1, answered('the parser in kotlin/.../core/Headers.kt decodes it'))
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

test('its own plan folder is written', async () => {
  const got = await fixed(1, answered('see .cf/work/7/question.md'))
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

test('a parent path is written', async () => {
  const got = await fixed(1, answered('see ../other/repo'))
  expect(got.applied).toEqual([{ applied: 'applied' }])
})

const SPANS = 'step 3 rails refused by rails\n\nauthority: 3 span(s)\n\nspans:\n  - cli/extra.ts:1 authority.outside_files\n'
  + '  - schema/0001_x.sql:1 authority.frozen_schema\n  - src/far.ts:1 authority.write_paths\n'

test('D5 only a named outside_files path gets a row', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'refusal.md', SPANS)
  const plan = planById(db, 7)
  expect(owned(home, plan, 'schema/0001_x.sql and src/far.ts')).toBe(false)
  expect(maybe(home, 7, 'issue.md')).toBe(ISSUE)
  expect(owned(home, plan, 'cli/extra.ts\nholds   it')).toBe(true)
  const row = '- `cli/extra.ts` — cli/extra.ts holds it\n'
  expect(maybe(home, 7, 'issue.md')).toBe(ISSUE.replace('## Standing', `## Outside the files\n\n${row}\n## Standing`))
  const once = maybe(home, 7, 'issue.md')
  expect(owned(home, plan, 'nothing refused is named')).toBe(false)
  expect(maybe(home, 7, 'issue.md')).toBe(once)
  expect(owned(home, plan, 'cli/extra.ts again')).toBe(true)
  expect(maybe(home, 7, 'issue.md')).toContain(`${row}- \`cli/extra.ts\` — cli/extra.ts again\n\n## Standing`)
})

test('a path is named only as a whole word', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'refusal.md', SPANS.replace('cli/extra.ts', 'extra.ts'))
  expect(owned(home, planById(db, 7), 'cli/extra.ts holds it')).toBe(false)
  expect(owned(home, planById(db, 7), 'extra.ts holds it.')).toBe(true)
})

test('a step-4 stop on an old step-3 refusal is not fenced', () => {
  const { db, home } = seeded(4)
  put(home, 7, 'refusal.md', `${SPANS}\n# Stopped\n\nspent 9.0M tokens.\n`)
  expect(fenced(home, planById(db, 7))).toBe(false)
  expect(owned(home, planById(db, 7), 'cli/extra.ts holds it')).toBe(false)
  expect(maybe(home, 7, 'issue.md')).toBe(ISSUE)
})

test('a clone with no HEAD accepts and excuses nothing', () => {
  const { db, home } = seeded(6)
  rmSync(join(srcDir(home, 7), '.git'), { recursive: true })
  git(srcDir(home, 7), ['init', '-q'])
  const plan = planById(db, 7)
  put(home, 7, 'refusal.md', 'step 6 ready refused\n\nspans:\n  - greptile:3/5\n')
  expect(accepted(home, plan, 'accept G1')).toBe(false)
  put(home, 7, 'refusal.md', 'step 6 ready refused\n\nspans:\n  - ci.red CI\n')
  expect(excusing(home, plan, 'ci.red CI overruled')).toBe(false)
  expect(maybe(home, 7, 'rulings.md')).toBeNull()
})

test('an overrules list naming every red span writes the block', () => {
  const { db, home } = seeded(6)
  const plan = planById(db, 7)
  put(home, 7, 'refusal.md', 'step 6 ready refused\n\nspans:\n  - ci.red CI\n  - ci.red smoke\n')
  expect(excusing(home, plan, 'flaky', ['ci.red CI'])).toBe(false)
  expect(unexcused(home, plan, 'flaky', ['ci.red CI'])).toEqual(['ci.red smoke'])
  expect(maybe(home, 7, 'rulings.md')).toBeNull()
  put(home, 7, 'refusal.md', 'step 6 ready refused\n\nspans:\n  - ci.red CI\n')
  expect(excusing(home, plan, 'the runner   is flaky', ['ci.red CI'])).toBe(true)
  expect(maybe(home, 7, 'rulings.md')).toBe(
    `\noverruled:\n  head: ${headSha(srcDir(home, 7)).slice(0, 12)}\n  spans: ci.red CI\n  reason: the runner is flaky\n`)
})

test('a stop that is not ready on red CI alone is not unexcused', () => {
  const { db, home } = seeded(6)
  put(home, 7, 'refusal.md', 'step 6 fork refused\n\nspans:\n  - ci.red CI\n')
  expect(unexcused(home, planById(db, 7), '', ['ci.red CI'])).toBeNull()
})

test('seeding a clone leaves no git process to write into it', () => {
  const trace = join(mkdtempSync(join(tmpdir(), 'cf-trace-')), 'events.json')
  vi.stubEnv('GIT_TRACE2_EVENT', trace)
  try {
    seeded(6)
  } finally {
    vi.unstubAllEnvs()
  }
  expect(readFileSync(trace, 'utf8').split('\n').filter((line) => /"event":"child_start".*"maintenance"/.test(line))).toEqual([])
})

test('D4 opened lists a stray row by clearing its flag', () => {
  const { db, home } = seeded(3)
  strays(db, 7, ['index.ts'])
  put(home, 7, 'rulings.md', 'see `index.ts`\n')
  expect(opened(db, home, 7)).toEqual([])
  expect(recorded(db, 7)).toEqual(['index.ts'])
  expect(filesOf(db, 7)).toEqual([{ path: 'index.ts', is_new: false }])
})

const ROUND_6 = ['**Ruling (CEO, 2026-10-05, round 6, pre-upstream):** Two small changes before this goes upstream.',
  '- `harness/kotlin-protocol-runner/src/main/kotlin/com/solana/paykit/protocolrunner/Main.kt`: add a 3-line header comment ... per the contract in `harness/src/protocol/runners/spawn.ts`. No other comments.']
const ROUND_9 = ['**Ruling (COO, 2026-10-06, round 9):** ... against a version `typescript/pnpm-lock.yaml` already pins on main.',
  '- Audit is ruled unrelated to this card. It must not send this job back as `ci_red`, and no builder touches `typescript/`, the lockfile or the audit shim.']
const RULINGS = [...ROUND_6, ...ROUND_9,
  '**Ruling (COO, 2026-10-07, round 10, Greptile on caliperforge/pay-kit#21 at 85236297):** Both P1 findings are overruled.',
  '- G4192451832 (opaque is decoded): the reference contract decodes `opaque` as base64url JSON (`go/cmd/protocol-runner/main.go:93` and `:142-146`)',
  '- G4192451856 ...: `harness/runners/kotlin.json` on main (from #179) calls the same prebuilt `build/install/...` binary',
  '**Ruling (COO, 2026-10-08):** The step-6 hold is the machine, not this job. #989 (2257679) makes the ready gate recompute bot_clean from current rulings, but the tick only lets step 6 run when the deliverable row already says bot_clean=1, and senior saved 0 before the round-10 ruling. Back to step 5 so senior writes a fresh deliverable under rounds 9 and 10; no code change, no builder run. A ticket fixes the pre-check so this does not recur.',
].join('\n')

function cited() {
  const { db, home } = seeded(3)
  for (const path of ['typescript/pnpm-lock.yaml', 'go/cmd/protocol-runner/main.go', 'harness/runners/kotlin.json', 'harness/src/protocol/runners/spawn.ts']) {
    mkdirSync(dirname(join(srcDir(home, 7), path)), { recursive: true })
    writeFileSync(join(srcDir(home, 7), path), '\n')
  }
  return { db, home }
}

test('D1 opened adds no path an older round cites', () => {
  const { db, home } = cited()
  put(home, 7, 'rulings.md', RULINGS)
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([])
})

test('D2 a line saying no builder touches it opens none', () => {
  const { db, home } = cited()
  put(home, 7, 'rulings.md', [...ROUND_6, ...ROUND_9].join('\n'))
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: 'typescript/pnpm-lock.yaml', is_new: false }])
})

test('D3 D4 the newest ruling adds its path, an older one not', () => {
  const { db, home } = seeded(3)
  mkdirSync(join(srcDir(home, 7), 'src'))
  writeFileSync(join(srcDir(home, 7), 'src/x.ts'), 'export {}\n')
  put(home, 7, 'rulings.md', '**Ruling (COO, 2026-10-07):** the builder edits `index.ts`.\n**Ruling (COO, 2026-10-08):** add `src/x.ts`.\n')
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: 'src/x.ts', is_new: false }])
})

test('D1 D3 plan files and placeholders are not refused', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'step-2.handback.md', 'handed back\n')
  mkdirSync(join(srcDir(home, 7), 'src'))
  writeFileSync(join(srcDir(home, 7), 'src/x.ts'), 'export {}\n')
  put(home, 7, 'rulings.md', 'see `step-2.handback.md:9`, `store/<file>` and `src/x.ts`\n')
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: 'src/x.ts', is_new: false }])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'pass', message: 'add src/x.ts: named in rulings.md' }])
})

test('D2 a path in neither folder is refused', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'rulings.md', 'see `src/gone.ts`\n')
  expect(opened(db, home, 7)).toEqual(['src/gone.ts'])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'refuse', message: 'not in the checkout: src/gone.ts' }])
})

test('D1 D2 a web path is refused, not added', () => {
  const { db, home } = seeded(3)
  writeFileSync(join(srcDir(home, 7), 'x.css'), '\n')
  put(home, 7, 'rulings.md', 'see `/x.css`\n')
  expect(opened(db, home, 7)).toEqual(['/x.css'])
  expect(filesOf(db, 7)).toEqual([])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'refuse', message: 'not in the checkout: /x.css' }])
})

function made() {
  const { db, home } = seeded(3)
  mkdirSync(join(srcDir(home, 7), 'src'))
  writeFileSync(join(srcDir(home, 7), 'src/x.ts'), 'export {}\n')
  return { db, home }
}

const DIRECTOR = (path: string) => ISSUE.replace('## Standing', `## Answer from the director (2026-10-08)\n\nadd \`${path}\`.\n\n## Standing`)

test('D1 a director answer in issue.md adds its path', () => {
  const { db, home } = made()
  put(home, 7, 'issue.md', DIRECTOR('src/x.ts'))
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: 'src/x.ts', is_new: false }])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'pass', message: 'add src/x.ts: named in issue.md' }])
})

test('D2 an issue.md ruling on a missing path is refused', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'issue.md', DIRECTOR('src/gone.ts'))
  expect(opened(db, home, 7)).toEqual(['src/gone.ts'])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'refuse', message: 'not in the checkout: src/gone.ts' }])
})

test('D3 non-ruling and older ruling sections open nothing', () => {
  const { db, home } = made()
  put(home, 7, 'issue.md', ['# hello', '## Files\n\n- `src/x.ts`', '## Ruling (COO, 2026-10-07)\n\nedit `src/x.ts`.',
    '## Ruling (COO, 2026-10-08)\n\nedit `index.ts`.', '## Out of scope\n\n- `src/x.ts`\n'].join('\n\n'))
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: 'index.ts', is_new: false }])
})

test('D4 a director rule widens the fence to its path', async () => {
  const { db, home } = made()
  const said = `---\nmove: rule\nwhy: the ruling names it\nanswer: the builder edits \`src/x.ts\`\n${CARRIES}\n---\n`
  await woke(db, home, stub('', said), now, () => undefined, { ...wire, comment: () => undefined })
  expect(fenceFor(db, 7, ['brief:files'])).toContain('src/x.ts')
})

test('D1 a director files line adds its paths to the fence', async () => {
  const { db, home } = made()
  writeFileSync(join(srcDir(home, 7), 'package.json'), '{}\n')
  const said = `---\nmove: rule\nwhy: the ruling names it\nanswer: the builder bumps the package\nfiles: package.json, src/x.ts\n${CARRIES}\n---\n`
  await woke(db, home, stub('', said), now, () => undefined, { ...wire, comment: () => undefined })
  expect(filesOf(db, 7)).toEqual([{ path: 'package.json', is_new: false }, { path: 'src/x.ts', is_new: false }])
  expect(eventsOf(db, 7, 'files')).toContainEqual({ actor: 'ruling', outcome: 'pass', message: 'add package.json: named in issue.md' })
  expect(fenceFor(db, 7, ['brief:files'])).toContain('package.json')
})

const SUBMODULE = 'git submodule add https://github.com/caliperforge/sky-ui.git site/sky-ui'

test('D2 files: none adds nothing, a missing path is refused', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'rulings.md', '**Ruling (COO, 2026-10-08):** add it.\nfiles: none\n')
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([])
  put(home, 7, 'rulings.md', '**Ruling (COO, 2026-10-08):** add it.\nfiles: src/gone.ts\n')
  expect(opened(db, home, 7)).toEqual(['src/gone.ts'])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'refuse', message: 'not in the checkout: src/gone.ts' }])
  put(home, 7, 'rulings.md', '**Ruling (COO, 2026-10-08):** add it.\nfiles: site/sky-ui\n')
  expect(opened(db, home, 7)).toEqual(['site/sky-ui'])
  expect(eventsOf(db, 7, 'files')).toContainEqual({ actor: 'ruling', outcome: 'refuse', message: 'not in the checkout: site/sky-ui' })
  put(home, 7, 'rulings.md', '**Ruling (COO, 2026-10-08):** add it.\nfiles: .gitmodules, site/sky-ui\n')
  expect(opened(db, home, 7)).toEqual(['.gitmodules', 'site/sky-ui'])
  expect(filesOf(db, 7)).toEqual([])
  expect(refuse(srcDir(home, 7), fenceFor(db, 7, ['brief:files']), '.gitmodules')).not.toBeNull()
  put(home, 7, 'rulings.md', `**Ruling (COO, 2026-10-09):** ${SUBMODULE}.\nfiles: src/gone.ts, site/sky-ui\n`)
  expect(opened(db, home, 7)).toEqual(['src/gone.ts'])
})

test('a ruling\'s files line lists a new file in a held folder', () => {
  const { db, home } = seeded(3)
  for (const dir of ['.github/workflows', 'data/objects']) mkdirSync(join(srcDir(home, 7), dir), { recursive: true })
  writeFileSync(join(srcDir(home, 7), '.github/workflows/daily.yml'), 'on: push\n')
  put(home, 7, 'issue.md', ISSUE.replace('## Standing',
    '## Answer from the director (2026-10-08)\n\nwrite `data/objects/x.header.json`.\nfiles: index.ts, .github/workflows/backfill.yml\n\n## Standing'))
  expect(opened(db, home, 7)).toEqual(['data/objects/x.header.json'])
  expect(filesOf(db, 7)).toEqual([{ path: 'index.ts', is_new: false }, { path: '.github/workflows/backfill.yml', is_new: true }])
  expect(eventsOf(db, 7, 'files')).toContainEqual({ actor: 'ruling', outcome: 'pass', message: 'add .github/workflows/backfill.yml: named in issue.md' })
  expect(refuse(srcDir(home, 7), fenceFor(db, 7, ['brief:files']), '.github/workflows/backfill.yml')).toBeNull()
})

test('D3 an older ruling\'s files line opens nothing', () => {
  const { db, home } = made()
  put(home, 7, 'rulings.md', `**Ruling (COO, 2026-10-07):** ${SUBMODULE}.\nfiles: src/x.ts\n**Ruling (COO, 2026-10-08):** done.\n`)
  put(home, 7, 'issue.md', ['# hello', `## Ruling (COO, 2026-10-07)\n\n${SUBMODULE}\nfiles: src/x.ts`, '## Ruling (COO, 2026-10-08)\n\ndone.\n'].join('\n\n'))
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([])
})

test('a ruling\'s submodule add lists its path before it exists', () => {
  const { db, home } = seeded(3)
  put(home, 7, 'issue.md', ISSUE.replace('## Standing', `## Answer from the director (2026-10-08)\n\n${SUBMODULE}, then pin it.\nfiles: .gitmodules, site/sky-ui\n\n## Standing`))
  const missed = opened(db, home, 7)
  expect(missed).not.toContain('site/sky-ui')
  expect(missed).not.toContain('.gitmodules')
  expect(filesOf(db, 7)).toEqual([{ path: 'site/sky-ui', is_new: true }, { path: '.gitmodules', is_new: true }])
  expect(eventsOf(db, 7, 'files')).toContainEqual({ actor: 'ruling', outcome: 'pass', message: 'add site/sky-ui: named in issue.md' })
  expect(eventsOf(db, 7, 'files')).toContainEqual({ actor: 'ruling', outcome: 'pass', message: 'add .gitmodules: named in issue.md' })
  const fence = fenceFor(db, 7, ['brief:files'])
  expect(fence).toEqual(expect.arrayContaining(['site/sky-ui', '.gitmodules']))
  expect(refuse(srcDir(home, 7), fence, 'site/sky-ui')).toBeNull()
  expect(refuse(srcDir(home, 7), fence, '.gitmodules')).toBeNull()
  const other = seeded(3)
  put(other.home, 7, 'rulings.md', `**Ruling (COO, 2026-10-07):** done.\n**Ruling (COO, 2026-10-08):** ${SUBMODULE}.\n`)
  expect(opened(other.db, other.home, 7)).toEqual([])
  expect(filesOf(other.db, 7)).toEqual([{ path: 'site/sky-ui', is_new: true }, { path: '.gitmodules', is_new: true }])
  expect(eventsOf(other.db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'pass', message: 'add site/sky-ui: named in rulings.md' },
    { actor: 'ruling', outcome: 'pass', message: 'add .gitmodules: named in rulings.md' }])
})

test('a submodule add lists an existing .gitmodules once', () => {
  const { db, home } = seeded(3)
  writeFileSync(join(srcDir(home, 7), '.gitmodules'), '')
  put(home, 7, 'issue.md', ISSUE.replace('## Standing', `## Answer from the director (2026-10-08)\n\n${SUBMODULE}.\nfiles: .gitmodules, site/sky-ui\n\n## Standing`))
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: '.gitmodules', is_new: false }, { path: 'site/sky-ui', is_new: true }])
  expect(eventsOf(db, 7, 'files').filter((e) => e.message.startsWith('add .gitmodules'))).toHaveLength(1)
})

test('a ruling\'s update --init lists a gitlink already on main', () => {
  const { db, home } = seeded(3)
  writeFileSync(join(srcDir(home, 7), '.gitmodules'), '')
  mkdirSync(join(srcDir(home, 7), 'site/sky-ui'), { recursive: true })
  put(home, 7, 'rulings.md', '**Ruling (COO, 2026-10-08):** git submodule update --init site/sky-ui.\nfiles: .gitmodules, site/sky-ui\n')
  expect(opened(db, home, 7)).toEqual([])
  expect(filesOf(db, 7)).toEqual([{ path: '.gitmodules', is_new: false }, { path: 'site/sky-ui', is_new: true }])
  const fence = fenceFor(db, 7, ['brief:files'])
  expect(refuse(srcDir(home, 7), fence, 'site/sky-ui')).toBeNull()
  expect(refuse(srcDir(home, 7), fence, '.gitmodules')).toBeNull()
})

test('a director waive\'s submodule add lists its path in the fence', async () => {
  const waived = async (url: string) => {
    const { db, home } = seeded(3)
    const said = `---\nmove: waive\nwhy: the ruling names it\ninstruction: git submodule add ${url} site/sky-ui, then pin it\n`
      + 'files: .gitmodules, site/sky-ui\nresume at: step 2\n---\n'
    await woke(db, home, stub('', said), now, () => undefined, wire)
    return { db, fence: fenceFor(db, 7, ['brief:files']), src: srcDir(home, 7) }
  }
  const got = await waived('https://github.com/caliperforge/sky-ui.git')
  expect(filesOf(got.db, 7)).toContainEqual({ path: 'site/sky-ui', is_new: true })
  expect(eventsOf(got.db, 7, 'files')).toContainEqual({ actor: 'ruling', outcome: 'pass', message: 'add site/sky-ui: named in issue.md' })
  expect(got.fence).toContain('site/sky-ui')
  expect(refuse(got.src, got.fence, 'site/sky-ui')).toBeNull()
  expect(got.fence).toContain('.gitmodules')
  expect(refuse(got.src, got.fence, '.gitmodules')).toBeNull()
  const gitlab = await waived('https://gitlab.com/caliperforge/sky-ui.git')
  expect(filesOf(gitlab.db, 7).map((f) => f.path)).not.toContain('site/sky-ui')
  expect(filesOf(gitlab.db, 7).map((f) => f.path)).not.toContain('.gitmodules')
  expect(refuse(gitlab.src, gitlab.fence, 'site/sky-ui')).not.toBeNull()
  expect(refuse(gitlab.src, gitlab.fence, '.gitmodules')).not.toBeNull()
})

async function aliased(answer: (alias: string) => string, setup: (s: { db: Db; home: string }) => void = () => undefined) {
  const { db, home } = seeded(3)
  const alias = join(mkdtempSync(join(tmpdir(), 'cf-alias-')), 'root')
  symlinkSync(home, alias)
  setup({ db, home })
  const said = `---\nmove: rule\nwhy: the ruling names it\nanswer: ${answer(alias)}\n${CARRIES}\n---\n`
  await woke(db, home, stub('', said), now, () => undefined, { ...wire, comment: () => undefined })
  return { events: eventsOf(db, 7, 'director'), issue: maybe(home, 7, 'issue.md') }
}

test('D1 a plan_files path through the other root applies', async () => {
  const got = await aliased((a) => `write ${a}/.cf/work/7/src/paydesk/tests/fixtures/check.stderr`,
    ({ db }) => { edit(db, 7, 'add', 'paydesk/tests/fixtures/check.stderr', 'ruling', 'x') })
  expect(got.issue).toContain(`/.cf/work/7/src/paydesk/tests/fixtures/check.stderr\n\n${CARRIES}\n\n## Standing\n`)
  expect(got.events).toEqual([{ actor: 'director', outcome: 'pass', message: 'rule: the ruling names it' }])
})

test('D2 a repo read at base.sha through the other root applies', async () => {
  const got = await aliased((a) => `read caliperforge/pay@${'a'.repeat(40)}:paydesk/scan.ts at ${a}/.cf/work/7/base.sha`)
  expect(got.issue).toContain(`caliperforge/pay@${'a'.repeat(40)}:paydesk/scan.ts`)
  expect(got.events).toEqual([{ actor: 'director', outcome: 'pass', message: 'rule: the ruling names it' }])
})

test('D4 a symlink out of the plan folder into tmpdir applies', async () => {
  const got = await aliased((a) => `write ${a}/.cf/work/7/src/out/x.ts`,
    ({ home }) => { symlinkSync(mkdtempSync(join(tmpdir(), 'cf-out-')), join(srcDir(home, 7), 'out')) })
  expect(got.issue).toContain(`/.cf/work/7/src/out/x.ts\n\n${CARRIES}\n\n## Standing\n`)
  expect(got.events).toEqual([{ actor: 'director', outcome: 'pass', message: 'rule: the ruling names it' }])
})

async function read(path: string, setup: (s: { db: Db; home: string }) => void = () => undefined) {
  const { db, home } = seeded(1)
  setup({ db, home })
  const said = `---\nmove: rule\nwhy: the ruling names it\nanswer: read ${path}\n${CARRIES}\n---\n`
  await woke(db, home, stub('', said), now, () => undefined, { ...wire, comment: () => undefined })
  return { events: eventsOf(db, 7, 'director'), ask: maybe(home, 7, 'ask.md') }
}

const research = ({ db }: { db: Db }) => { db.exec("UPDATE plans SET template = 'research' WHERE id = 7") }

const PASS = [{ actor: 'director', outcome: 'pass', message: 'rule: the ruling names it' }]

const outputs = (folder: string) => (s: { db: Db; home: string }) => {
  research(s)
  put(s.home, 7, 'ask.md', `the ask\n\n**Output:** ~/cf_work/${folder}/\n`)
}

const INPUT = 'the ask\n\nusing only the files in ~/cf_work/fink-1411a/\n'

const inputs = (s: { db: Db; home: string }) => {
  research(s)
  put(s.home, 7, 'ask.md', INPUT)
}

test('D1 a file committed at base.sha applies at step 1', async () => {
  const got = await read('/bench/run_pair.py', ({ home }) => {
    const src = srcDir(home, 7)
    mkdirSync(join(src, 'bench'))
    writeFileSync(join(src, 'bench/run_pair.py'), '\n')
    git(src, ['add', 'bench/run_pair.py'])
    git(src, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'bench'])
    put(home, 7, 'base.sha', git(src, ['rev-parse', 'HEAD']))
    rmSync(join(src, 'bench'), { recursive: true })
  })
  expect(got.events).toEqual(PASS)
  expect(got.ask).toContain('\n\nread /bench/run_pair.py\n')
})

test('D2 a research plan\'s unwritten sources.json applies', async () => {
  const got = await read('/sources.json', research)
  expect(got.events).toEqual(PASS)
  expect(got.ask).toContain('\n\nread /sources.json\n')
})

test('D2 a file in the plan folder applies', async () => {
  const got = await read('/question.md')
  expect(got.events).toEqual(PASS)
  expect(got.ask).toContain('\n\nread /question.md\n')
})

test.each(['/bench/gone.py', '/sources.json'])('D4 %s applies', async (path) => {
  const got = await read(path, ({ home }) => { put(home, 7, 'base.sha', git(srcDir(home, 7), ['rev-parse', 'HEAD'])) })
  expect(got.events).toEqual(PASS)
  expect(got.ask).toContain(`\n\nread ${path}\n`)
})

const HAND = 'after merge, hand check `~/cf_work/fuzz-bench-runs/fizz-1575/logs` for new crashes'
const DROPPED = (path: string) => [{ actor: 'director', outcome: 'needs_coo',
  message: `rule did not apply, the answer names a path a ruling may not carry (${path}): the ruling names it` }]

test('D1 a hand-check citation outside the root applies', async () => {
  const seen: Db[] = []
  const got = await aliased(() => HAND, ({ db }) => { seen.push(db) })
  expect(got.events).toEqual([{ actor: 'director', outcome: 'pass', message: 'rule: the ruling names it' }])
  expect(got.issue).toContain(`\n\n${HAND}\n\n${CARRIES}\n\n## Standing\n`)
  expect(seen.map((db) => filesOf(db, 7))).toEqual([[]])
})

const FIZZ = 'context in `~/.claude/skills/fizz`; edit `seats/house_generator/prompt.md`'

test('D1 a ruling citing an outside folder edits in the root', async () => {
  const seen: Db[] = []
  const got = await aliased(() => FIZZ, ({ db, home }) => {
    seen.push(db)
    mkdirSync(join(srcDir(home, 7), 'seats/house_generator'), { recursive: true })
    writeFileSync(join(srcDir(home, 7), 'seats/house_generator/prompt.md'), '\n')
  })
  expect(got.events).toEqual(PASS)
  expect(got.issue).toContain(`\n\n${FIZZ}\n\n${CARRIES}\n\n## Standing\n`)
  const prompt = { path: 'seats/house_generator/prompt.md', is_new: false }
  expect(seen.map((db) => [filesOf(db, 7), fenceFor(db, 7, ['brief:files'])])).toEqual([[[prompt], [prompt.path]]])
})

const climb = (home: string) => relative(srcDir(home, 7), join(homedir(), 'notes/x.ts'))

test.each([
  { name: '~/notes', answer: () => 'the builder edits `~/notes/x.ts`' },
  { name: 'a hand check', answer: () => `edit \`~/notes/x.ts\`; ${HAND}` },
  { name: '~/.ssh', answer: () => 'read `~/.ssh/config`' },
  { name: 'the homedir', answer: () => `read ${homedir()}/notes/x.ts` },
  { name: '~/cf_work/..', answer: () => 'read `~/cf_work/../x`' },
  { name: 'a climb', answer: (h: string) => `read ${climb(h)}` },
])('D2 a ruling naming $name applies, nothing fenced', async ({ answer }) => {
  let root = ''
  const seen: Db[] = []
  const got = await aliased(() => answer(root), ({ db, home }) => { root = home; seen.push(db) })
  expect(got.events).toEqual(PASS)
  expect(got.issue).toContain(`\n\n${answer(root)}\n\n${CARRIES}\n\n## Standing\n`)
  expect(seen.map((db) => [filesOf(db, 7), fenceFor(db, 7, ['brief:files'])])).toEqual([[[], []]])
})

test.each([
  { answer: () => 'nothing on main brings back `.cf/work/1647/src/.git`', path: '.cf/work/1647/src/.git' },
  { answer: (h: string) => `write ${h}/.cf/work/354/ask.md`, path: '.cf/work/354/ask.md' },
  { answer: () => 'read `.cf/work/2223/fuzz-bench/results/gone/`', path: '.cf/work/2223/fuzz-bench/results/gone/' },
])('D3 a ruling naming $path is dropped', async ({ answer, path }) => {
  let root = ''
  const got = await aliased(() => answer(root), ({ home }) => { root = home })
  expect(got.issue).toBe(ISSUE)
  expect(got.events).toEqual(DROPPED(path))
})

const SOURCE = 'the source is `.cf/work/1942/run-12735.transcript.jsonl`; keep the guard'
const transcript = ({ home }: { home: string }) => { put(home, 1942, 'run-12735.transcript.jsonl', '{}\n') }

test('D1 a ruling citing a file in another job folder applies', async () => {
  const seen: Db[] = []
  const got = await aliased(() => SOURCE, (s) => { transcript(s); seen.push(s.db) })
  expect(got.events).toEqual(PASS)
  expect(got.issue).toContain(`\n\n${SOURCE}\n\n${CARRIES}\n\n## Standing\n`)
  expect(seen.map((db) => [filesOf(db, 7), fenceFor(db, 7, ['brief:files'])])).toEqual([[[], []]])
})

test('D2 that file cited by absolute path and line applies', async () => {
  const got = await aliased((a) => `the source is ${a}/.cf/work/1942/run-12735.transcript.jsonl:12.`, transcript)
  expect(got.events).toEqual(PASS)
})

const RESULTS = 'the results are in `.cf/work/2223/fuzz-bench/results/euler-earn-m01/`'

test('D1 a ruling citing a folder in another job folder applies', async () => {
  const seen: Db[] = []
  const got = await aliased(() => RESULTS, ({ db, home }) => {
    mkdirSync(join(home, '.cf/work/2223/fuzz-bench/results/euler-earn-m01'), { recursive: true })
    seen.push(db)
  })
  expect(got.events).toEqual(PASS)
  expect(got.issue).toContain(`\n\n${RESULTS}\n\n${CARRIES}\n\n## Standing\n`)
  expect(seen.map((db) => [filesOf(db, 7), fenceFor(db, 7, ['brief:files'])])).toEqual([[[], []]])
})

test.each([
  'the SODA service takes the cutout at `/sync` (`/async` for jobs)',
])('D1 a ruling naming %s applies', async (answer) => {
  const got = await aliased(() => answer)
  expect(got.events).toEqual(PASS)
  expect(got.issue).toContain(`\n\n${answer}\n\n${CARRIES}\n\n## Standing\n`)
})

test.each([
  { id: 'D1', answer: 'the /sync route returns 200' },
  { id: 'D2', answer: 'write `~/cf_work/1614/rubin.ts`', setup: outputs('1614') },
  { id: 'D3', answer: 'read .cf/work/7' },
  { id: 'D3', answer: 'read .cf/work/1654' },
  { id: 'D3', answer: 'read `.cf/work/1654/`' },
  { id: 'D1', answer: 'read `~/cf_work/1716/`', setup: outputs('1716') },
  { id: 'D2', answer: `read \`${homedir()}/cf_work/surfpool-data-scan/inventory.ts\``, setup: outputs('surfpool-data-scan') },
  { id: 'D3', answer: 'the docs live under `/sdks/`' },
  { id: 'D1', answer: 'read `~/cf_work/fink-1411a/out/.`', setup: inputs },
  { id: 'D1', answer: 'read `~/cf_work/1802/`' },
  { id: 'D1', answer: `read \`${homedir()}/cf_work/surfpool-data-scan/inventory.ts\`` },
  { id: 'D4', answer: 'clear `/tmp`' },
  { id: 'D4', answer: 'clear `/tmp/`' },
  { id: 'D4', answer: 'read /etc/x' },
  { id: 'D4', answer: 'read /..' },
  { id: 'D4', answer: 'read ../x' },
  { id: 'D4', answer: 'edit /Users/x/elsewhere/file.ts' },
  { id: 'D4', answer: `read ${mkdtempSync(join(tmpdir(), 'cf-other-'))}/site.ts` },
  { id: 'D4', answer: 'clear `~/cf_work`' },
  { id: 'D4', answer: 'write `~/cf_work/1615/x.ts`', setup: outputs('1614') },
  { id: 'D4', answer: `write \`${homedir()}/cf_work/1615/x.ts\``, setup: outputs('1614') },
  { id: 'D4', answer: 'write `~/cf_work/fink-1411a/out/x.ts`', setup: ({ home }: { home: string }) => { put(home, 7, 'ask.md', INPUT) } },
])('$id $answer applies', async ({ answer, setup }) => {
  expect((await aliased(() => answer, setup)).events).toEqual(PASS)
})

test('D5 a director return opens the path rulings.md names', async () => {
  const { db, home } = seeded(3)
  put(home, 7, 'rulings.md', 'the builder edits `index.ts`\n')
  await woke(db, home, stub('', '---\nmove: return\nwhy: the ruling names the file\n---\n'), now, () => undefined, wire)
  expect(filesOf(db, 7)).toEqual([{ path: 'index.ts', is_new: false }])
  expect(eventsOf(db, 7, 'files')).toEqual([{ actor: 'ruling', outcome: 'pass', message: 'add index.ts: named in rulings.md' }])
})
