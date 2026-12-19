import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../../checks/sqlite.ts'
import { planRow } from '../../../runner/index.ts'
import { load } from '../../../runner/rules.ts'
import { verdictRows } from '../../../store/verdict.ts'
import { record } from '../../record.ts'
import { identifiers } from '../index.ts'

const root = join(import.meta.dirname, '../../..')

function fixture(name: string): string {
  return readFileSync(join(import.meta.dirname, name), 'utf8')
}

test('refuses a missing file, a line past its end, an absent ADR', () => {
  const verdict = identifiers(root, fixture('red.text.md'))
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.origin_kind).toBe('rail')
  expect(verdict.origin_ref).toBe('identifiers')
  expect(verdict.spans).toEqual([
    'text:3 identifier.unresolved',
    'text:3 identifier.unresolved',
    'text:4 identifier.unresolved',
  ])
  expect(verdict.message).toContain('rails/fact-light/index.ts, rails/diff.ts:900, ADR 0009')
})

test('passes a text whose every identifier resolves in the tree', () => {
  const verdict = identifiers(root, fixture('green.text.md'))
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('ignores a name whose first segment is not a tree directory', () => {
  expect(identifiers(root, 'merged upstream-org/project and https://github.com/o/r/pull/3').spans).toEqual([])
})

test('reads a plus as part of a file name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, 'Atelier'))
  writeFileSync(join(dir, 'Atelier', 'Source+Runs.swift'), '')
  expect(identifiers(dir, 'the query lives in Atelier/Source+Runs.swift').outcome).toBe('pass')
  expect(identifiers(dir, 'see Atelier/Source+Seats.swift').message).toContain('Atelier/Source+Seats.swift')
})

const deletion = '--- a/Atelier/X.swift\n+++ /dev/null\n@@ -1 +0,0 @@\n-struct X {}\n'

function atelier(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, 'Atelier'))
  return dir
}

test('passes a folder the diff deletes', () => {
  const verdict = identifiers(atelier(), 'removed Atelier/Gone/ and `Atelier/Go`', deletion.replace('Atelier/X', 'Atelier/Gone/X'))
  expect(verdict.message).toContain('name no source in the tree: Atelier/Go')
  expect(verdict.spans).toHaveLength(1)
})

test('passes a path the diff deletes', () => {
  const verdict = identifiers(atelier(), 'removed Atelier/X.swift', deletion)
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('refuses a path neither on disk nor deleted', () => {
  const verdict = identifiers(atelier(), 'see Atelier/Y.swift', deletion)
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.message).toContain('Atelier/Y.swift')
})

function made(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, 'a'))
  return dir
}

test('passes a ## Deleted row neither tree nor diff holds', () => {
  for (const row of ['- a/made.rs', '- a/made.rs — built by mistake']) {
    const verdict = identifiers(made(), `## Deleted\n${row}\n`)
    expect(verdict.outcome).toBe('pass')
    expect(verdict.spans).toEqual([])
  }
})

test('refuses a ## Deleted path named again in prose', () => {
  const verdict = identifiers(made(), 'removed a/made.rs as unused\n## Deleted\n- a/made.rs\n')
  expect(verdict.spans).toEqual(['text:1 identifier.unresolved'])
  expect(verdict.message).toContain('a/made.rs')
})

test('refuses a missing path outside ## Deleted', () => {
  const verdict = identifiers(made(), 'see a/other.rs\n## Deleted\n- a/made.rs\n---\nsummary: x\n')
  expect(verdict.spans).toEqual(['text:1 identifier.unresolved'])
  expect(verdict.message).toContain('a/other.rs')
})

test('passes a folder named with or without a line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, 'lib', 'forge-std'), { recursive: true })
  expect(identifiers(dir, 'pinned `lib/forge-std:1` and `lib/forge-std`').outcome).toBe('pass')
  const verdict = identifiers(dir, 'see `lib/Gone.sol:3`')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.message).toContain('lib/Gone.sol:3')
})

function swift(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, 'swift'))
  return dir
}

test('skips the hand-back summary line', () => {
  expect(identifiers(swift(), '---\nsummary: built with swift/xcodebuild\n---\n').outcome).toBe('pass')
})

test('refuses the name on a line after the summary', () => {
  const verdict = identifiers(swift(), '---\nsummary: x\n---\nran `swift/xcodebuild`\n')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.spans).toEqual(['text:4 identifier.unresolved'])
  expect(verdict.message).toContain('swift/xcodebuild')
})

test('passes a gitignored path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  mkdirSync(join(dir, 'typescript'))
  writeFileSync(join(dir, '.gitignore'), 'dist\n')
  expect(identifiers(dir, 'built `typescript/packages/mpp/dist`').outcome).toBe('pass')
})

test('passes an extensionless name in prose', () => {
  expect(identifiers(swift(), 'ran swift/xcodebuild').outcome).toBe('pass')
})

test('refuses a backticked missing file with a line', () => {
  const verdict = identifiers(swift(), 'see `swift/Missing.swift:12`')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.message).toContain('swift/Missing.swift:12')
})

function kotlin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, 'kotlin'))
  return dir
}

test('passes a path shortened with a ... segment', () => {
  const verdict = identifiers(kotlin(), 'see `kotlin/.../mpp/core/Headers.kt:124`')
  expect(verdict.outcome).toBe('pass')
  expect(verdict.spans).toEqual([])
})

test('refuses the same path written out in full', () => {
  const verdict = identifiers(kotlin(), 'see `kotlin/mpp/core/Headers.kt:124`')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.message).toContain('kotlin/mpp/core/Headers.kt:124')
})

test('refuses only the full path beside a shortened one', () => {
  const verdict = identifiers(kotlin(), 'see `kotlin/.../mpp/core/Headers.kt:124`\nand `kotlin/Missing.kt`')
  expect(verdict.spans).toEqual(['text:2 identifier.unresolved'])
})

test('refuses a backticked missing file in the repo', () => {
  const verdict = identifiers(root, 'see `sequencer/gone.ts`')
  expect(verdict.outcome).toBe('refuse')
  expect(verdict.message).toContain('sequencer/gone.ts')
})

test('a path ending a sentence keeps its full stop out of the name', () => {
  expect(identifiers(root, 'the gate lives in rails/diff.ts.').outcome).toBe('pass')
})

test('writes a verdicts row the store accepts', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const id = record(db, join(import.meta.dirname, '..'), plan, identifiers(root, fixture('red.text.md')), 0.01)
  expect(verdictRows(db, plan)).toMatchObject([{ id, gate: 'pre_review', step: 3, kind: 'rail', outcome: 'refuse', rail_id: 'identifiers',
    origin_kind: 'rail', origin_ref: 'identifiers' }])
})

test('resolves a dot-directory path, refuses a missing one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-ids-'))
  mkdirSync(join(dir, '.github'))
  writeFileSync(join(dir, '.github', 'dependabot.yml'), 'version: 2\n')
  expect(identifiers(dir, 'updated `.github/dependabot.yml`').outcome).toBe('pass')
  const missing = identifiers(dir, 'updated `.github/gone.yml`')
  expect(missing.outcome).toBe('refuse')
  expect(missing.message).toContain('.github/gone.yml')
})
