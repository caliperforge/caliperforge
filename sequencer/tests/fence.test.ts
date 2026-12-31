import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { refuse } from '../../runner/index.ts'
import { runRows } from '../../store/events.ts'
import { filesOf, record } from '../../store/files.ts'
import { amend } from '../../store/lanes.ts'
import { dropPlan } from '../../store/plans.ts'
import { refusalsOf } from '../../store/refusals.ts'
import { cooLite } from '../director.ts'
import { BRIEF_FILES, broken, deletions, fenceFor, renumbered, strays } from '../fence.ts'
import { tick } from '../index.ts'
import { modes } from '../moded.ts'
import { fetchMain, get, git, MAIN, mergeMain, put, srcDir } from '../workspace.ts'
import { CARRIED, internalPlan, moveMain, ours, plan, stub, watched, world, type World } from './world.ts'

const ID = 2
const LISTED = ['sequencer/fence.ts', 'sequencer/rails.ts']
const OWNED = '## Outside the files\n\n- `cli/extra.ts` — the command the ask names lives there\n'
const OWNS = CARRIED.replace('built\n\n', `built\n\n${OWNED}\n`)
const RULE = '---\nmove: rule\nwhy: the ask needs it\nanswer: the command the ask names lives in cli/extra.ts\ninstruction: keep cli/extra.ts\nresume at: step 3\n---\n'
const RETURN = '---\nmove: return\nwhy: the builder reverts it\n---\n'

function mine(): World {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, ID)
  return w
}

async function stray(handback: string): Promise<{ w: World; rails: unknown }> {
  const w = mine()
  return { w, rails: await strayed(w, handback) }
}

async function strayed(w: World, handback: string, before = (): unknown => null, director?: string): Promise<unknown> {
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(handback))
  mkdirSync(join(srcDir(w.root, ID), 'cli'), { recursive: true })
  writeFileSync(join(srcDir(w.root, ID), 'cli/extra.ts'), 'export const extra = 1\n')
  before()
  return (await tick(w.db, w.root, stub(handback, 0, director)))[0]
}

const mergedMain = (w: World) => (): void => {
  moveMain(w.root, 'sequencer/landed.ts', 'export const landed = 1\n')
  fetchMain(srcDir(w.root, ID))
  mergeMain(srcDir(w.root, ID))
}

async function directed(move: string): Promise<World> {
  const w = mine()
  await strayed(w, CARRIED, undefined, RULE)
  w.db.exec(`INSERT INTO settings (key, value, who, origin_kind, origin_ref, set_at)
    VALUES ('director.apply', '1', 'ceo', 'ruling', 't', '2026-09-28')`)
  await cooLite(w.db, w.root, plan(w.db, ID), stub(CARRIED, 0, move), new Date(), () => undefined, watched([], w.root, ID))
  return w
}

test('listed, beside a listed file, or filled by step 3', () => {
  const touched = ['sequencer/rails.ts', 'sequencer/tests/fence.test.ts', 'sequencer/fence.test.ts',
    'sequencer/tests/fixtures/a.diff', 'rules/roster/writer.yaml', 'rules.seed.sql']
  expect(strays(touched, LISTED, '')).toEqual([])
  expect(strays(['sequencer/seat.ts', 'cli/tests/x.test.ts'], LISTED, '')).toEqual(['sequencer/seat.ts', 'cli/tests/x.test.ts'])
  expect(strays(['sequencer/seat.ts'], [], '')).toEqual([])
})

test('a per-seat roster file is admitted, its neighbours are not', () => {
  expect(strays(['rules/roster/fixer.yaml'], LISTED, '')).toEqual([])
  const outside = ['rules/rosters/x.yaml', 'rules/registry/x.yaml']
  expect(strays(outside, LISTED, '')).toEqual(outside)
})

test('a row owns a stray only with its reason, under its heading', () => {
  expect(strays(['cli/extra.ts'], LISTED, OWNED)).toEqual([])
  expect(strays(['cli/extra.ts'], LISTED, '## Outside the files\n\n- `cli/extra.ts`\n')).toEqual(['cli/extra.ts'])
  expect(strays(['cli/extra.ts'], LISTED, OWNED.replace('## Outside the files', '## Notes'))).toEqual(['cli/extra.ts'])
})

test('D6 a brief row owns a stray only with its reason', () => {
  expect(strays(['cli/extra.ts'], LISTED, '', OWNED)).toEqual([])
  expect(strays(['cli/extra.ts'], LISTED, '', '## Outside the files\n\n- `cli/extra.ts`\n')).toEqual(['cli/extra.ts'])
})

test('a folder row owns the strays under it only with its reason', () => {
  expect(strays(['cli/extra.ts', 'cli/a/b.ts'], LISTED, '', '## Outside the files\n\n- `cli/` — the commands live there\n')).toEqual([])
  expect(strays(['cli/extra.ts'], LISTED, '', '## Outside the files\n\n- `cli/`\n')).toEqual(['cli/extra.ts'])
})

test('package files are admitted only under a Pinned row', () => {
  const files = ['package.json', 'package-lock.json']
  expect(strays(files, LISTED, '', '## Pinned\n\n- `a@1.0.0`\n')).toEqual([])
  expect(strays(files, LISTED, '', '## Pinned\n\n')).toEqual(files)
  expect(strays(files, LISTED, '')).toEqual(files)
})

test('an owned stray passes the rails and goes to review', async () => {
  const { w, rails } = await stray(OWNS)
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'pass' })
  expect(plan(w.db, ID).step).toBe(4)
})

test('D1 an unowned stray stops for the director', async () => {
  const w = mine()
  const rails = await strayed(w, CARRIED, undefined, RULE)
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'refuse', spans: ['cli/extra.ts:1 authority.outside_files'] })
  expect(runRows(w.db).filter((r) => r.plan === ID && r.step > 3)).toEqual([])
  expect(plan(w.db, ID)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  expect(runRows(w.db).filter((r) => r.plan === ID && r.seat === 'director')).toHaveLength(1)
  for (const part of ['cli/extra.ts', '- `cli/extra.ts` — ']) expect(get(w.root, ID, 'refusal.md')).toContain(part)
})

test('a merged main\'s file is no stray; the real stray still is', async () => {
  const w = mine()
  const rails = await strayed(w, CARRIED, mergedMain(w), RULE)
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'refuse', spans: ['cli/extra.ts:1 authority.outside_files'] })
  expect(get(w.root, ID, 'base.sha').trim()).toBe(git(srcDir(w.root, ID), ['rev-parse', MAIN]).trim())
})

test('over a merged main, an owned stray goes to review', async () => {
  const w = mine()
  await strayed(w, OWNS, mergedMain(w))
  expect(plan(w.db, ID).step).toBe(4)
})

test('D2 a director rule owns the stray; the rails pass', async () => {
  const w = await directed(RULE)
  expect(get(w.root, ID, 'issue.md')).toContain('## Outside the files\n\n- `cli/extra.ts` — the command the ask names lives in cli/extra.ts\n')
  expect(plan(w.db, ID)).toMatchObject({ state: 'queued', step: 3 })
  expect((await tick(w.db, w.root, stub(CARRIED)))[0]).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'pass' })
  expect(plan(w.db, ID).step).toBe(4)
})

test('D3 a director return sends the stray to the builder', async () => {
  const w = await directed(RETURN)
  expect(plan(w.db, ID)).toMatchObject({ state: 'running', step: 2 })
  expect(refusalsOf(w.db, ID)).toBe(1)
})

test('D4 a frozen migration goes back to the builder', async () => {
  const w = mine()
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED))
  mkdirSync(join(srcDir(w.root, ID), 'schema'), { recursive: true })
  writeFileSync(join(srcDir(w.root, ID), 'schema/0001_x.sql'), 'SELECT 1;\n')
  const rails = (await tick(w.db, w.root, stub(CARRIED, 0, RULE)))[0]
  expect(rails).toMatchObject({ plan: ID, step: 3, outcome: 'refuse', spans: ['schema/0001_x.sql:1 authority.frozen_schema'] })
  expect(plan(w.db, ID).step).toBe(2)
  expect(runRows(w.db).filter((r) => r.seat === 'director')).toEqual([])
})

test('D5 no profiles: the write fence refuses an unowned stray', async () => {
  const w = mine()
  rmSync(join(w.root, 'profiles'), { recursive: true })
  const rails = await strayed(w, CARRIED)
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'refuse', spans: ['cli/extra.ts:1 authority.write_paths'] })
})

test('D6 a plan with a target reads its repo\'s profile, not ours', async () => {
  const w = mine()
  const rails = await strayed(w, CARRIED, () => { amend(w.db, ID, { target_id: 1 }) })
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'refuse', spans: ['cli/extra.ts:1 authority.write_paths'] })
})

async function targeted(handback: string, issueRows: string, unlisted = false): Promise<{ w: World; rails: unknown }> {
  const w = mine()
  const rails = await strayed(w, handback, () => {
    if (unlisted) record(w.db, ID, [])
    amend(w.db, ID, { target_id: 1 })
    put(w.root, ID, 'issue.md', `${get(w.root, ID, 'issue.md')}\n${issueRows}`)
  })
  return { w, rails }
}

const authoritySpans = (rails: unknown): string[] =>
  ((rails as { spans: string[] }).spans).filter((s) => s.includes('authority'))

test('an issue.md row lists its stray on a target plan', async () => {
  const { w, rails } = await targeted(CARRIED, OWNED)
  expect(authoritySpans(rails)).toEqual([])
  expect(filesOf(w.db, ID).map((f) => f.path)).toContain('cli/extra.ts')
  expect(fenceFor(w.db, ID, [BRIEF_FILES])).toContain('cli/extra.ts')
})

test('an issue.md row lists its stray on a plan with no list', async () => {
  const { w, rails } = await targeted(CARRIED, OWNED, true)
  expect(authoritySpans(rails)).toEqual([])
  expect(filesOf(w.db, ID).map((f) => f.path)).toContain('cli/extra.ts')
  expect(fenceFor(w.db, ID, [BRIEF_FILES])).toContain('cli/extra.ts')
})

test('with no list and no issue.md row, the stray is refused', async () => {
  const { w, rails } = await targeted(CARRIED, '', true)
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'refuse', spans: ['cli/extra.ts:1 authority.write_paths'] })
  expect(filesOf(w.db, ID).map((f) => f.path)).not.toContain('cli/extra.ts')
  expect((await targeted(CARRIED, OWNED.replace('cli/extra.ts', 'cli/other.ts'), true)).rails).toMatchObject({ outcome: 'refuse', spans: ['cli/extra.ts:1 authority.write_paths'] })
})

test('an issue.md folder row lists the strays under it', async () => {
  const { w, rails } = await targeted(CARRIED, '## Outside the files\n\n- `cli/` — the commands live there\n')
  expect(authoritySpans(rails)).toEqual([])
  expect(filesOf(w.db, ID).map((f) => f.path)).toContain('cli/extra.ts')
})

test('a handback row alone leaves a target plan refused', async () => {
  const { w, rails } = await targeted(OWNS, '')
  expect(rails).toMatchObject({ plan: ID, step: 3, name: 'rails', outcome: 'refuse', spans: ['cli/extra.ts:1 authority.write_paths'] })
  expect(filesOf(w.db, ID).map((f) => f.path)).not.toContain('cli/extra.ts')
})

test('issue.md rows widen a brief-files fence', () => {
  const w = mine()
  record(w.db, ID, [])
  expect(fenceFor(w.db, ID, [BRIEF_FILES])).toEqual([])
  expect(fenceFor(w.db, ID, [BRIEF_FILES], OWNED)).toEqual(['cli/extra.ts'])
  const folder = fenceFor(w.db, ID, [BRIEF_FILES], '## Outside the files\n\n- `cli/` — the commands live there\n')
  expect(folder).toEqual(['cli'])
  expect(refuse(srcDir(w.root, ID), folder, 'cli/a/b.ts')).toBeNull()
  expect(fenceFor(w.db, ID, [BRIEF_FILES], '## Outside the files\n\n- `cli/extra.ts`\n')).toEqual([])
  expect(fenceFor(w.db, ID, [BRIEF_FILES], OWNED.replace('## Outside the files', '## Notes'))).toEqual([])
})

test('D3 only an unlisted failing test on a changed path returns', () => {
  const src = mkdtempSync(join(tmpdir(), 'cf-broken-'))
  mkdirSync(join(src, 'store/tests'), { recursive: true })
  writeFileSync(join(src, 'store/tests/x.test.ts'), "import { x } from '../x.ts'\n")
  expect(broken(src, ['store/tests/x.test.ts:1 x'], ['store/y.ts'], ['store/x.ts'])).toEqual(['store/tests/x.test.ts'])
  expect(broken(src, ['store/tests/x.test.ts:1 x'], ['store/tests/x.test.ts'], ['store/x.ts'])).toBeNull()
  expect(broken(src, [], ['store/y.ts'], ['store/x.ts'])).toBeNull()
})

const NOTED = `## Deleted

- rules/registry/140-director_coo_hand_step.yaml

I removed the \`director_coo_hand_step\` row (formerly line 55) from \`rules.seed.sql\`. I also removed the 6-line block from \`sequencer/tests/fixtures/registry.yaml\` and the name from the \`fresh\` list in \`sequencer/tests/drift-check.test.ts\`. Every other row, hash and date is unchanged. I left \`sequencer/director.ts\` and \`rules/registry/73-director_to_fixer.yaml\` alone.

What I ran:
- **\`npm run typecheck\`, \`npm run lint\`:** both clean.
- **\`npm run tight\`:** "3 file(s) and the description are Tight".
- **\`npm run test -- checks/ratchet.test.ts\`:** 17 passed.
- **\`npm run test -- sequencer/tests/drift-check.test.ts sequencer/tests/registry.test.ts\`:** 3 failed, 54 passed. These are the three tests above, all caused by the file not yet being deleted.

What I did not check:
- These tests going green once the file is gone. I have no shell to delete it, so step 3 shows that.
- The digest \`check\` (D4). There is no npm script for it here, so I didn't run it.
\`\`\`
---
summary: x
done:
  - id: D1
    status: done
---
\`\`\`
`

test('a `+` path reads, a pathless row is unread, blanks skipped', () => {
  const plus = 'Atelier/Services/Dashboard/DashboardSource+Spend.swift'
  expect(deletions(`## Deleted\n\n- ${plus}\n`)).toEqual({ paths: [plus], unread: [] })
  expect(deletions('## Deleted\n\n- fuzz_bench.egg-info/PKG-INFO\n')).toEqual({ paths: ['fuzz_bench.egg-info/PKG-INFO'], unread: [] })
  expect(deletions('## Deleted\n\n- src/a.ts — why\n\n- the old spend file\n\n---\ndone:\n---\n'))
    .toEqual({ paths: ['src/a.ts'], unread: [] })
  expect(deletions('## Deleted\n\n- src/a.ts\n\nWhat I ran:\n- **`npm run lint`:** clean.\n- 3 failed, 54 passed.\n'))
    .toEqual({ paths: ['src/a.ts'], unread: [] })
  expect(deletions(NOTED)).toEqual({ paths: ['rules/registry/140-director_coo_hand_step.yaml'], unread: [] })
  expect(deletions('## Deleted\n- src/a.ts\n\n```\n---\nsummary: x\n---\n```\n'))
    .toEqual({ paths: ['src/a.ts'], unread: [] })
  expect(deletions('## Deleted\n\n- a/b.rs\n\nThe test now checks the edge.\nIt also covers the empty case.\n'))
    .toEqual({ paths: ['a/b.rs'], unread: [] })
  expect(deletions('## Deleted\n\n- not a path at all\n')).toEqual({ paths: [], unread: ['- not a path at all'] })
  expect(deletions('## Deleted\n\n- src/a.ts\nThen the next one.\n- src/b.ts\n')).toEqual({ paths: ['src/a.ts', 'src/b.ts'], unread: [] })
  expect(deletions('## Deleted\n\n- a/b.rs\n- removed: D1 x | file: a/b.test.ts | why: retired by brief line \'a/b.test.ts (deleted)\'\n'))
    .toEqual({ paths: ['a/b.rs'], unread: [] })
  expect(deletions('## Deleted\n\n- removed: x | file: a/b.test.ts | why: replaced by \'y\'\n')).toEqual({ paths: [], unread: [] })
  expect(deletions('## Deleted\n\n- removed: x | file: a/b.test.ts\n'))
    .toEqual({ paths: [], unread: ['- removed: x | file: a/b.test.ts'] })
  expect(deletions('## Deleted\n\n- a/b.rs\n\n## Checks I ran\n- npm run lint: clean\n')).toEqual({ paths: ['a/b.rs'], unread: [] })
  expect(deletions('## Deleted\n\n- a/b.rs\n\n### Checks I ran\n- src/c.ts\n- npm run lint: clean\n'))
    .toEqual({ paths: ['a/b.rs'], unread: [] })
  expect(deletions('## Deleted\n\n- the old spend file\n\n### What I couldn\'t run\n- the browser check\n'))
    .toEqual({ paths: [], unread: ['- the old spend file'] })
})

test('a code-fence line is not a row; a prose row is still unread', () => {
  expect(deletions('## Deleted\n\n```\n- src/a.ts\n- src/b.ts\n```\n')).toEqual({ paths: ['src/a.ts', 'src/b.ts'], unread: [] })
  expect(deletions('## Deleted\n\n- src/a.ts\n```\n\n```yaml\n---\ndone:\n---\n```\n')).toEqual({ paths: ['src/a.ts'], unread: [] })
  expect(deletions('## Deleted\n\n```\n- the old spend file\n```\n')).toEqual({ paths: [], unread: ['- the old spend file'] })
})

test('a mode row reads; another mode or prose is unread', () => {
  expect(modes('## Modes\n\n```\n- 100755 scripts/build\n- 100644 `src/a.ts`\n```\n\n---\ndone:\n---\n'))
    .toEqual({ rows: [['100755', 'scripts/build'], ['100644', 'src/a.ts']], unread: [] })
  expect(modes('## Modes\n\n- 100777 src/a.ts\n- make it executable\n')).toEqual({ rows: [], unread: ['- 100777 src/a.ts', '- make it executable'] })
  expect(modes('## Modes\n\n- 100755 scripts/build\n\n### Checks I ran\n- npm run lint: clean\n'))
    .toEqual({ rows: [['100755', 'scripts/build']], unread: [] })
  expect(modes('built\n')).toEqual({ rows: [], unread: [] })
})

test('a new migration numbered at or below one the checkout holds', () => {
  const src = mkdtempSync(join(tmpdir(), 'cf-schema-'))
  mkdirSync(join(src, 'schema'))
  for (const f of ['0020_leases.sql', '0021_parts.sql', '0018_label.sql']) writeFileSync(join(src, 'schema', f), '')
  const made = (path: string): string => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+SELECT 1;\n`
  expect(renumbered(src, made('schema/0018_label.sql'))).toEqual(['schema/0018_label.sql'])
  expect(renumbered(src, made('schema/0022_next.sql'))).toEqual([])
  expect(renumbered(src, '--- a/schema/0021_parts.sql\n+++ b/schema/0021_parts.sql\n@@ -1 +1 @@\n+x\n')).toEqual([])
})
