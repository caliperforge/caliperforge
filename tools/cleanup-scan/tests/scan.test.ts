import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { unreached } from '../scan.ts'

const RUN = join(import.meta.dirname, '..', 'run.ts')

const run = (...args: string[]) => spawnSync(process.execPath, [RUN, ...args], { encoding: 'utf8' })

const SCHEMA = `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE live_table (
  id INTEGER,
  dead_col TEXT
);
CREATE TABLE dead_table (
  id INTEGER
);
INSERT INTO settings (key, value) VALUES ('ghost.level.max', '1'), ('shown.key', '2'), ('quiet.key', '3');
`

const TREE: Record<string, string> = {
  'cli/cf.ts': `import { used } from '../lib/a.ts'
import { via } from '../lib/re.ts'
process.stdout.write(\`\${used}\${via} SELECT id, key, value FROM live_table, settings 'ghost.level.' 'shown.key'\`)
`,
  'lib/a.ts': 'export const used = 1\nexport const onlyTested = 2\n',
  'lib/re.ts': "export { via } from './b.ts'\n",
  'lib/b.ts': 'export const via = 3\nexport const unseen = 4\n',
  'lib/orphan.ts': 'export const orphaned = 5\n',
  'lib/tests/a.test.ts': "import { onlyTested } from '../a.ts'\nexport const read = [onlyTested, 'dead_table', 'quiet.key']\n",
  'schema/0001_init.sql': SCHEMA,
}

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cleanup-scan-'))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}

const ROWS = unreached(tree(TREE))

const at = (kind: string, name: string) => ROWS.filter((r) => r.kind === kind && r.name === name)

test('an export only a test imports is listed, a reached one not', () => {
  expect(at('export', 'onlyTested')).toEqual([{ kind: 'export', at: 'lib/a.ts:2', name: 'onlyTested',
    looked: 'import { onlyTested } from lib/a.ts in 4 reachable files; only in lib/tests/a.test.ts' }])
  expect(at('export', 'used')).toEqual([])
  expect(at('export', 'via')).toEqual([])
})

test('an unreached file is listed once without its exports', () => {
  expect(at('file', 'lib/orphan.ts')).toEqual([{ kind: 'file', at: 'lib/orphan.ts:1', name: 'lib/orphan.ts',
    looked: 'an import of lib/orphan.ts in 4 reachable files; nowhere' }])
  expect(at('export', 'orphaned')).toEqual([])
})

test('unread tables, columns and keys name the files naming them', () => {
  expect(at('table', 'dead_table')).toEqual([{ kind: 'table', at: 'schema/0001_init.sql:6', name: 'dead_table',
    looked: '\\bdead_table\\b in 4 reachable files; only in lib/tests/a.test.ts' }])
  expect(at('setting', 'quiet.key')).toEqual([{ kind: 'setting', at: 'schema/0001_init.sql:9', name: 'quiet.key',
    looked: "'quiet.key' in 4 reachable files; only in lib/tests/a.test.ts" }])
  expect(at('column', 'live_table.dead_col')).toHaveLength(1)
  expect([...at('table', 'live_table'), ...at('column', 'live_table.id'), ...at('setting', 'shown.key')]).toEqual([])
})

test('a key read through a two-segment prefix is not listed', () => {
  expect(at('setting', 'ghost.level.max')).toEqual([])
})

test('a root with no schema folder exits 1 naming the path', () => {
  const dir = tree({ 'cli/cf.ts': '' })
  const ran = run(dir)
  expect(ran.status).toBe(1)
  expect(ran.stderr).toContain(join(dir, 'schema'))
})

test('run prints one tab-separated row per name and the count', () => {
  const ran = run(tree(TREE))
  expect(ran.status).toBe(0)
  expect(ran.stdout).toBe([
    'column\tschema/0001_init.sql:4\tlive_table.dead_col\t\\bdead_col\\b in 4 reachable files; nowhere',
    'export\tlib/a.ts:2\tonlyTested\timport { onlyTested } from lib/a.ts in 4 reachable files; only in lib/tests/a.test.ts',
    'export\tlib/b.ts:2\tunseen\timport { unseen } from lib/b.ts in 4 reachable files; nowhere',
    'file\tlib/orphan.ts:1\tlib/orphan.ts\tan import of lib/orphan.ts in 4 reachable files; nowhere',
    "setting\tschema/0001_init.sql:9\tquiet.key\t'quiet.key' in 4 reachable files; only in lib/tests/a.test.ts",
    'table\tschema/0001_init.sql:6\tdead_table\t\\bdead_table\\b in 4 reachable files; only in lib/tests/a.test.ts',
    '6 unreached',
    '',
  ].join('\n'))
})
