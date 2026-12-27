import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../../checks/sqlite.ts'
import { planRow } from '../../../runner/index.ts'
import { load } from '../../../runner/rules.ts'
import { verdictRows } from '../../../store/verdict.ts'
import { record } from '../../record.ts'
import { retired, weakened } from '../index.ts'

const root = join(import.meta.dirname, '../../..')

function fixture(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
}

test('refuses removed, loosened and skipped assertions when green', () => {
  const verdict = weakened(fixture('red.diff'), 'green')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.origin_kind).toBe('rail')
  expect(verdict.origin_ref).toBe('test-weakened')
  expect(verdict.spans).toEqual([
    'src/tests/parse.test.ts:7 test.weakened.removed',
    'src/tests/parse.test.ts:7 test.weakened.loosened',
    'src/tests/parse.test.ts:10 test.weakened.skipped',
  ])
})

test('passes a diff that strengthens its assertions', () => {
  const verdict = weakened(fixture('green.diff'), 'green')
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('does not fire while the suite is red', () => {
  const verdict = weakened(fixture('red.diff'), 'red')
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toHaveLength(3)
})

const deleted = 'diff --git a/t/a.test.ts b/t/a.test.ts\ndeleted file mode 100644\n--- a/t/a.test.ts\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-test(\'parses\', () => {\n-  expect(parse(F)).toBe(1)\n-})\n'
const block = '-test(\'parses\', () => {\n-  expect(parse(F)).toBe(1)\n-})\n'
const header = '--- a/t/b.test.ts\n+++ b/t/b.test.ts\n@@ -1,6 +1,3 @@\n test(\'stays\', () => {\n'
const dropped = `${header}   expect(keep()).toBe(1)\n })\n${block}`

test('refuses deleting a whole test file while the suite is green', () => {
  const verdict = weakened(deleted, 'green')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['t/a.test.ts:1 test.weakened.removed'])
})

test('passes the deletion of a test file whose path is named', () => {
  const verdict = weakened(deleted, 'green', 'drop t/a.test.ts: covered by t/b.test.ts')
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('passes a removed test block whose title is named', () => {
  expect(weakened(dropped, 'green', 'remove parses').outcome).toBe('pass')
})

test('refuses a removed test block when named names another test', () => {
  expect(weakened(dropped, 'green', 'remove other').spans).toEqual(['t/b.test.ts:4 test.weakened.removed'])
})

test('refuses a kept test\'s lost assertion beside a named removal', () => {
  const verdict = weakened(`${header}-  expect(keep()).toBe(1)\n })\n${block}`, 'green', 'remove parses')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['t/b.test.ts:2 test.weakened.removed'])
})

const loosened = `${header}+  expect(keep()).toBeNull()\n   expect(keep()).toBe(1)\n })\n${block}`

test('passes a loose assertion added beside a named removal', () => {
  const verdict = weakened(loosened, 'green', 'remove parses')
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('refuses a loose assertion beside a removal named for another', () => {
  expect(weakened(loosened, 'green', 'remove other').spans).toEqual(['t/b.test.ts:2 test.weakened.loosened'])
})

const TITLES = ['one', 'two', 'three', 'four']
const retiring = (t: string): string => `-test('${t}', () => {\n-  const a = parse(F)\n \n-  expect(a).toBe(1)\n-})\n`
const shaped = `--- a/t/c.test.ts\n+++ b/t/c.test.ts\n@@ -1,20 +1,7 @@\n test('kept', () => {\n-  expect(two()).toBe(2)\n+  expect(two()).toBe(6)\n })\n${TITLES.map(retiring).join('')}`
const removal = (t: string): string => `- removed: ${t} | file: t/c.test.ts | why: retired by brief line 'drop ${t}'`
const listing = TITLES.map(removal).join('\n')

test('D1 passes a 1978-shaped diff whose every title is listed', () => {
  expect(weakened(shaped, 'green', TITLES.join(' ')).outcome).toBe('refuse')
  expect(weakened(shaped, 'green', '', listing)).toMatchObject({ outcome: 'pass', spans: [] })
})

test('D2 refuses as today with one title missing from the block', () => {
  const verdict = weakened(shaped, 'green', '', TITLES.slice(1).map(removal).join('\n'))
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['t/c.test.ts:2 test.weakened.removed'])
})

test('D3 refuses an added .skip with or without the block', () => {
  const skipped = shaped.replace(' })\n', ` })\n+${['test', 'skip'].join('.')}('later', () => {})\n`)
  expect(weakened(skipped, 'green', '', listing).spans).toEqual(['t/c.test.ts:4 test.weakened.skipped'])
  expect(weakened(skipped, 'green').spans).toEqual(['t/c.test.ts:2 test.weakened.removed', 't/c.test.ts:4 test.weakened.skipped'])
})

test('D4 lines off the shape and a titleless file judge as today', () => {
  const off = ['- removed: one | file: t/c.test.ts', '- removed: one | file: t/c.test.ts | why: replaced by two'].join('\n')
  expect(retired(`${off}\nprose\n${removal('one')}\n`, removal('two'))).toBe(`${removal('one')}\n${removal('two')}`)
  expect(retired([removal('one'), ...off.split('\n')].map((l) => `- \`${l}\``).join('\n'), `* \`${removal('two')}\``)).toBe(`${removal('one')}\n${removal('two')}`)
  expect(weakened(shaped, 'green', '', TITLES.map((t) => off.replaceAll('one', t)).join('\n')).spans).toEqual(['t/c.test.ts:2 test.weakened.removed'])
  const titleless = `${header}-  expect(keep()).toBe(1)\n })\n`
  const stays = '- removed: stays | file: t/b.test.ts | why: retired by brief line \'x\''
  expect(weakened(titleless, 'green', '', stays).spans).toEqual(['t/b.test.ts:2 test.weakened.removed'])
})

const lost = `${header}-  expect(keep()).toBe(1)\n })\n`
const line = (text: string, path = 't/b.test.ts', why = " | why: retired by brief line 'drop it'"): string => `- removed: ${text} | file: ${path}${why}`

test('passes a kept test\'s removed assertion whose line is listed', () => {
  expect(weakened(lost, 'green', '', line('expect(keep()).toBe(1)'))).toMatchObject({ outcome: 'pass', spans: [] })
  for (const listing of ['', line('expect(other()).toBe(1)'), line('expect(keep()).toBe(1)', 't/c.test.ts'), line('expect(keep()).toBe(1)', 't/b.test.ts', ''), line('expect(keep()).toBe(1)', 't/b.test.ts', ' | why: dropped')]) {
    expect(weakened(lost, 'green', '', listing).spans).toEqual(['t/b.test.ts:2 test.weakened.removed'])
  }
})

test('spares only the listed line, never an added skip', () => {
  const two = `${header}-  expect(keep()).toBe(1)\n   expect(mid()).toBe(0)\n-  expect(other()).toBe(2)\n })\n`
  expect(weakened(two, 'green', '', line('expect(keep()).toBe(1)')).spans).toEqual(['t/b.test.ts:3 test.weakened.removed'])
  const skipped = `${header}-  expect(keep()).toBe(1)\n+${['test', 'skip'].join('.')}('later', () => {})\n })\n`
  expect(weakened(skipped, 'green', '', line('expect(keep()).toBe(1)')).spans).toEqual(['t/b.test.ts:2 test.weakened.skipped'])
})

test('D5 the refuse names removed-tests.md and the line shape', () => {
  expect(weakened(shaped, 'green').message).toContain('removed-tests.md as `- removed: <exact test title> | file: <path> | why: replaced by \'<new title>\'`')
})

const escaped = (source: string): string => `--- a/t/c.test.ts\n+++ b/t/c.test.ts\n@@ -1,4 +1,1 @@\n test('kept', () => {\n-test(${source}, () => {\n-  expect(a).toBe(1)\n-})\n`

test.each([
  ["'a job\\'s files stay'", "a job's files stay"],
  ['"say \\"hi\\" stays"', 'say "hi" stays'],
  ['`the \\`job\\` stays`', 'the `job` stays'],
])('reads the escaped-quote title %s whole', (source, title) => {
  expect(weakened(escaped(source), 'green', '', removal(title))).toMatchObject({ outcome: 'pass', spans: [] })
  const verdict = weakened(escaped(source), 'green')
  expect(verdict.spans).toEqual(['t/c.test.ts:2 test.weakened.removed'])
  expect(verdict.message).toContain(`not listed: '${title}'`)
})

test('refuses a listing of the title cut at its escaped quote', () => {
  expect(weakened(escaped("'a job\\'s files stay'"), 'green', '', removal('a job\\')).outcome).toBe('refuse')
})

test('refuses a removed XCTAssert under a Swift Tests folder', () => {
  const diff = '--- a/swift/Tests/A/B.swift\n+++ b/swift/Tests/A/B.swift\n@@ -1,2 +1,1 @@\n func testB() {\n-  XCTAssertEqual(a, b)\n'
  expect(weakened(diff, 'green').spans).toEqual(['swift/Tests/A/B.swift:2 test.weakened.removed'])
})

test('refuses a t.Skip added to a Go test', () => {
  const diff = '--- a/x_test.go\n+++ b/x_test.go\n@@ -1,1 +1,2 @@\n func TestX(t *testing.T) {\n+\tt.Skip("flaky")\n'
  expect(weakened(diff, 'green').spans).toEqual(['x_test.go:2 test.weakened.skipped'])
})

test('refuses an assert_eq! removed from a Rust source file', () => {
  const diff = '--- a/src/lib.rs\n+++ b/src/lib.rs\n@@ -1,2 +1,1 @@\n fn parses() {\n-    assert_eq!(parse("1"), 1);\n'
  const verdict = weakened(diff, 'green')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['src/lib.rs:2 test.weakened.removed'])
})

const ledger = (ignore = '#[ignore = "needs a Ledger"]', name = 'diagnose_attached_ledger'): string[] => ['#[test]', ignore, `fn ${name}() {}`]
const moving = (from: string[], to: string[]): string =>
  `--- a/src/lib.rs\n+++ b/src/lib.rs\n@@ -1,4 +1,4 @@\n${from.map((l) => `-${l}\n`).join('')} fn other() {}\n${to.map((l) => `+${l}\n`).join('')}`

test('passes a moved, identical ignored Rust test', () => {
  expect(weakened(moving(ledger(), ledger()), 'green')).toMatchObject({ outcome: 'pass', spans: [] })
})

test('refuses a newly ignored Rust test, new or existing', () => {
  expect(weakened(moving([], ledger()), 'green').spans).toEqual(['src/lib.rs:3 test.weakened.skipped'])
  const gained = '--- a/src/lib.rs\n+++ b/src/lib.rs\n@@ -1,1 +1,2 @@\n+#[ignore]\n fn other() {}\n'
  expect(weakened(gained, 'green').spans).toEqual(['src/lib.rs:1 test.weakened.skipped'])
})

test('refuses a changed ignore reason or one moved to another fn', () => {
  expect(weakened(moving(ledger('#[ignore = "a"]'), ledger('#[ignore = "b"]')), 'green').spans).toEqual(['src/lib.rs:3 test.weakened.skipped'])
  expect(weakened(moving(ledger('#[ignore]', 'a'), ledger('#[ignore]', 'b')), 'green').spans).toEqual(['src/lib.rs:3 test.weakened.skipped'])
})

test('passes a moved, identical skipped test beside a new one', () => {
  const skip = (title: string): string => `${['test', 'skip'].join('.')}('${title}', () => {})`
  const diff = `--- a/t/d.test.ts\n+++ b/t/d.test.ts\n@@ -1,2 +1,3 @@\n-${skip('later')}\n test('kept', () => {})\n+${skip('later')}\n+${skip('newer')}\n`
  expect(weakened(diff, 'green').spans).toEqual(['t/d.test.ts:3 test.weakened.skipped'])
})

const rust = (body: string) => `diff --git a/src/old.rs b/src/old.rs\ndeleted file mode 100644\n--- a/src/old.rs\n+++ /dev/null\n@@ -1,3 +0,0 @@\n${body}`

test('passes deleting a Rust file with no assertion in it', () => {
  expect(weakened(rust('-fn old() {\n-    1\n-}\n'), 'green').outcome).toBe('pass')
})

test('refuses deleting a Rust file that held an assert!', () => {
  expect(weakened(rust('-fn t() {\n-    assert!(ok());\n-}\n'), 'green').spans).toEqual(['src/old.rs:1 test.weakened.removed'])
})

const replaced = (t: string, path: string): string => `- removed: ${t} | file: ${path} | why: replaced by 'test_row_maps_to_near_record'`
const python = '--- a/tests/test_neo.py\n+++ b/tests/test_neo.py\n@@ -1,6 +1,3 @@\n import neo\n-def test_ra_is_hours_times_15():\n-    assert ra(1) == 15\n-    assert ra(2) == 30\n-def test_times_cross_the_month_end():\n-    assert cross(31) == 1\n+def test_row_maps_to_near_record():\n+    assert near(ROW) == RECORD\n'

test('passes a Python diff whose removed titles are listed', () => {
  const listing = ['test_ra_is_hours_times_15', 'test_times_cross_the_month_end'].map((t) => replaced(t, 'tests/test_neo.py')).join('\n')
  expect(weakened(python, 'green', '', listing)).toMatchObject({ outcome: 'pass', spans: [] })
})

test('refuses that Python diff with one title unlisted, naming it', () => {
  const verdict = weakened(python, 'green', '', replaced('test_ra_is_hours_times_15', 'tests/test_neo.py'))
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['tests/test_neo.py:2 test.weakened.removed'])
  expect(verdict.message).toContain("not listed: 'test_times_cross_the_month_end'")
})

const swapped = (path: string, from: string, to: string, check: string): string =>
  `--- a/${path}\n+++ b/${path}\n@@ -1,4 +1,3 @@\n-${from} {\n-\t${check}("a")\n-\t${check}("b")\n-}\n+${to} {\n+\t${check}("c")\n+}\n`

test.each([
  ['x_test.go', 'func TestOld(t *testing.T)', 'TestOld', 'func TestNew(t *testing.T)', 't.Fatalf'],
  ['src/lib.rs', 'fn old_parse()', 'old_parse', 'fn new_parse()', 'assert_eq!'],
])('passes a listed removed test in %s, refuses it unlisted', (path, from, title, to, check) => {
  const diff = swapped(path, from, to, check)
  expect(weakened(diff, 'green', '', replaced(title, path))).toMatchObject({ outcome: 'pass', spans: [] })
  const verdict = weakened(diff, 'green', title)
  expect(verdict.spans).toEqual([`${path}:1 test.weakened.removed`])
  expect(verdict.message).toContain(`not listed: '${title}'`)
})

const STATUS = 'assertEquals(200, stub.status)'
const SIGNER = 'src/test/kotlin/SignerTest.kt'
const STUB = 'src/test/kotlin/HttpsStub.kt'
const losing = (path = SIGNER, copies = 1): string => `--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,2 @@\n fun signs() {\n${`-    ${STATUS}\n`.repeat(copies)} }\n`
const gaining = (path = STUB, own = '', from = '/dev/null'): string => `--- ${from}\n+++ b/${path}\n@@ -1,2 +1,3 @@\n fun ok(stub: Stub) {\n${own}+  ${STATUS}\n }\n`

test('passes an assertion moved word for word to another test file', () => {
  expect(weakened(losing() + gaining(), 'green')).toMatchObject({ outcome: 'pass', spans: [] })
})

test('refuses that assertion removed with no copy added', () => {
  expect(weakened(losing(), 'green').spans).toEqual([`${SIGNER}:2 test.weakened.removed`])
})

test('refuses two removed copies against one added copy', () => {
  expect(weakened(losing(SIGNER, 2) + gaining(), 'green').spans).toEqual([`${SIGNER}:2 test.weakened.removed`])
  const other = 'src/test/kotlin/VerifierTest.kt'
  expect(weakened(losing() + losing(other) + gaining(), 'green').spans).toEqual([`${other}:2 test.weakened.removed`])
})

test('refuses an assertion moved into a non-test file', () => {
  expect(weakened(losing() + gaining('src/main/kotlin/Stub.kt'), 'green').spans).toEqual([`${SIGNER}:2 test.weakened.removed`])
})

test('refuses the receiving file\'s own removal beside a move', () => {
  const diff = losing() + gaining(STUB, '-  assertTrue(stub.open)\n', `a/${STUB}`)
  expect(weakened(diff, 'green').spans).toEqual([`${STUB}:2 test.weakened.removed`])
})

test('refuses a loosened or skipped test beside a passing move', () => {
  const skip = ['test', 'skip'].join('.')
  const diff = `--- a/t/a.test.ts\n+++ b/t/a.test.ts\n@@ -1,3 +1,3 @@\n test('a', () => {\n-  expect(a).toBe(1)\n-  expect(b).toBe(2)\n+  expect(b).toBeNull()\n })\n+${skip}('later', () => {})\n--- a/t/helper.test.ts\n+++ b/t/helper.test.ts\n@@ -1,1 +1,2 @@\n export function ok() {\n+  expect(a).toBe(1)\n }\n`
  expect(weakened(diff, 'green').spans).toEqual(['t/a.test.ts:2 test.weakened.loosened', 't/a.test.ts:4 test.weakened.skipped'])
})

test('ignores a weakened line outside a test file', () => {
  const diff = '--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1,1 +1,1 @@\n-expect(x).toBe(1)\n+expect(x).toBeDefined()\n'
  expect(weakened(diff, 'green').spans).toEqual([])
})

test('writes a verdicts row the store accepts', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const id = record(db, join(import.meta.dirname, '..'), plan, weakened(fixture('red.diff'), 'green'), 0.01)
  expect(verdictRows(db, plan)).toMatchObject([{ id, gate: 'pre_review', kind: 'rail', outcome: 'refuse', rail_id: 'test-weakened', origin_kind: 'rail', origin_ref: 'test-weakened' }])
})
