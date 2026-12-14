import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { checks, type Run } from '../checks.ts'
import type { Outside } from '../gates.ts'

const KT = 'adapters/kotlin/src/main/kotlin/Adapter.kt'

const KEYCHAIN = { 'package.json': '{}', 'settings.gradle.kts': '', gradlew: '', 'adapters/kotlin/build.gradle.kts': '', [KT]: '' }

const GRADLEW = ['./gradlew', ':adapters:kotlin:installDist check', '']

function nested(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-gradle-'))
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
  return dir
}

/** Every call `checks()` makes as `[bin, args, cwd]`, cwd relative to `src`; a command starting with `red` exits 1. */
function ran(src: string, touched: string[], red = '', outside: Outside | null = null): { failure: ReturnType<typeof checks>; calls: string[][] } {
  const calls: string[][] = []
  const run: Run = (args, cwd, bin = 'npm') => {
    calls.push([bin, args.join(' '), cwd.slice(src.length + 1)])
    return red !== '' && `${bin} ${args.join(' ')}`.startsWith(red) ? { ok: false, code: '1', output: 'BUILD FAILED' } : { ok: true, output: '' }
  }
  return { failure: checks(src, {}, run, [], outside, touched), calls }
}

const gradlews = (calls: string[][]): string[][] => calls.filter(([bin]) => bin === './gradlew')

test('a touched .kt under a wrapper root runs its ./gradlew', () => {
  const { failure, calls } = ran(nested(KEYCHAIN), [KT])
  expect(failure).toBeNull()
  expect(gradlews(calls)).toEqual([GRADLEW])
})

test('touching settings, build file and .kt runs ./gradlew once', () => {
  expect(gradlews(ran(nested(KEYCHAIN), ['settings.gradle.kts', 'adapters/kotlin/build.gradle.kts', KT]).calls)).toEqual([GRADLEW])
})

test('a red ./gradlew fails the step and runs nothing after it', () => {
  const { failure, calls } = ran(nested(KEYCHAIN), [KT], './gradlew')
  expect(failure).toMatchObject({ script: 'build', command: './gradlew :adapters:kotlin:installDist check', code: '1' })
  expect(calls).toEqual([GRADLEW])
})

test('go test runs at the root after ./gradlew', () => {
  const src = nested({ ...KEYCHAIN, 'go.mod': 'module x\n', 'adapters/kotlin/adapter_test.go': '' })
  expect(ran(src, [KT]).calls.slice(0, 2)).toEqual([GRADLEW, ['go', 'test ./adapters/kotlin/', '']])
  const tagged = nested({ ...KEYCHAIN, 'go.mod': 'module x\n', 'adapters/kotlin/adapter_test.go': '//go:build adapters\n\npackage kotlin\n' })
  expect(ran(tagged, [KT]).calls.slice(0, 2)).toEqual([GRADLEW, ['go', 'test -tags adapters ./adapters/kotlin/', '']])
})

test('no wrapper root, build file or touched .kt runs no ./gradlew', () => {
  const without = (path: string): Record<string, string> => Object.fromEntries(Object.entries(KEYCHAIN).filter(([p]) => p !== path))
  expect(gradlews(ran(nested(without('gradlew')), [KT]).calls)).toEqual([])
  expect(gradlews(ran(nested(without('adapters/kotlin/build.gradle.kts')), [KT]).calls)).toEqual([])
  expect(gradlews(ran(nested(KEYCHAIN), ['settings.gradle.kts']).calls)).toEqual([])
})

const GO = 'cmd/keychain-diff/main.go'

const MODULE = { ...KEYCHAIN, 'go.mod': 'module x\n', 'adapters/kotlin/adapter_test.go': '', [GO]: '' }

const OURS: Outside = { language: 'go', files: [GO], ours: true }

test('our own go plan installs Go-tested Gradle projects first', () => {
  const { failure, calls } = ran(nested(MODULE), [GO], '', OURS)
  expect(failure).toBeNull()
  expect(calls).toEqual([['gofmt', '-s -l .', ''], ['go', 'vet ./...', ''], ['./gradlew', ':adapters:kotlin:installDist', ''], ['go', 'test ./...', '']])
})

test('a red installDist fails as build and runs no go test', () => {
  const { failure, calls } = ran(nested(MODULE), [GO], './gradlew', OURS)
  expect(failure).toMatchObject({ script: 'build', command: './gradlew :adapters:kotlin:installDist', code: '1' })
  expect(calls.at(-1)).toEqual(['./gradlew', ':adapters:kotlin:installDist', ''])
})

test("a stranger's go plan runs no ./gradlew", () => {
  expect(gradlews(ran(nested(MODULE), [GO], '', { language: 'go', files: [GO] }).calls)).toEqual([])
})

test('no wrapper root or no Go test in the project, no installDist', () => {
  const without = (path: string): Record<string, string> => Object.fromEntries(Object.entries(MODULE).filter(([p]) => p !== path))
  for (const path of ['gradlew', 'settings.gradle.kts', 'adapters/kotlin/adapter_test.go']) expect(gradlews(ran(nested(without(path)), [GO], '', OURS).calls)).toEqual([])
})

const ADAPTERS = '//go:build adapters\n\npackage adapter\n'

const TESTS = ['adapters/kotlin/adapter_test.go', 'adapters/typescript/adapter_test.go']

const withTests = (body: string): Record<string, string> => ({ ...KEYCHAIN, 'go.mod': 'module x\n', ...Object.fromEntries(TESTS.map((t) => [t, body])) })

const TYPESCRIPT: Outside = { language: 'typescript', files: ['adapters/typescript/adapter.ts', KT, ...TESTS], ours: true }

const INSTALL = ['./gradlew', ':adapters:kotlin:installDist', '']

const TAGGED = ['go', 'test -tags adapters ./...', '']

test('an ours TypeScript plan runs tagged tests after installDist', () => {
  const { failure, calls } = ran(nested(withTests(ADAPTERS)), [KT, ...TESTS], '', TYPESCRIPT)
  expect(failure).toBeNull()
  expect(calls).toEqual([['gofmt', '-s -l .', ''], ['go', 'vet ./...', ''], INSTALL, ['go', 'test ./...', ''],
    GRADLEW, ['go', 'test -tags adapters ./adapters/kotlin/', ''], INSTALL, TAGGED])
})

test('a red tagged go test refuses as test', () => {
  const { failure, calls } = ran(nested(withTests(ADAPTERS)), [KT, ...TESTS], 'go test -tags adapters ./...', TYPESCRIPT)
  expect(failure).toMatchObject({ script: 'test', command: 'go test -tags adapters ./...', code: '1' })
  expect(calls.at(-1)).toEqual(TAGGED)
})

test('a !adapters or untagged test adds no tagged run', () => {
  for (const body of ['//go:build !adapters\n\npackage adapter\n', 'package adapter\n']) {
    expect(ran(nested(withTests(body)), [KT, ...TESTS], '', TYPESCRIPT).calls.filter(([, args]) => args?.includes('-tags'))).toEqual([])
  }
})

test("a stranger's TypeScript plan runs go gates, no ./gradlew", () => {
  const { language, files } = TYPESCRIPT
  expect(ran(nested(withTests(ADAPTERS)), [KT, ...TESTS], '', { language, files }).calls)
    .toEqual([['gofmt', '-l .', ''], ['go', 'vet ./...', ''], ['go', 'build ./...', ''], ['go', 'test -race ./...', '']])
})

const ADAPTED = { ...withTests(ADAPTERS), 'go.mod': 'module github.com/caliperforge/keychain-diff\n', 'adapters/rust/Cargo.toml': '', 'adapters/go/go.mod': 'module x\n', '.git/info/exclude': '' }

const CARGO = ['cargo', 'build --release --manifest-path adapters/rust/Cargo.toml', '']

const GOBUILD = ['go', 'build -o keychain-diff-go .', 'adapters/go']

test('an ours plan builds the Rust and Go adapters before go test', () => {
  const { failure, calls } = ran(nested(ADAPTED), [KT, ...TESTS], '', TYPESCRIPT)
  expect(failure).toBeNull()
  expect(calls.slice(-4)).toEqual([INSTALL, CARGO, GOBUILD, TAGGED])
})

test('a red cargo or go build fails as build and runs no go test', () => {
  const cargo = ran(nested(ADAPTED), [KT, ...TESTS], 'cargo build', TYPESCRIPT)
  expect(cargo.failure).toMatchObject({ script: 'build', command: 'cargo build --release --manifest-path adapters/rust/Cargo.toml' })
  expect(cargo.calls.at(-1)).toEqual(CARGO)
  const go = ran(nested(ADAPTED), [KT, ...TESTS], 'go build', TYPESCRIPT)
  expect(go.failure).toMatchObject({ script: 'build', command: 'go build -o keychain-diff-go . (in adapters/go/)' })
  expect(go.calls.at(-1)).toEqual(GOBUILD)
})

test("a stranger's plan runs no cargo or go build", () => {
  const { calls } = ran(nested(ADAPTED), [GO], '', { language: 'go', files: [GO] })
  expect(calls.filter(([bin, args]) => bin === 'cargo' || args?.startsWith('build'))).toEqual([])
})

test("the Go adapter's binary is excluded from staging", () => {
  const src = nested(ADAPTED)
  ran(src, [KT, ...TESTS], '', TYPESCRIPT)
  expect(readFileSync(join(src, '.git/info/exclude'), 'utf8').split('\n')).toContain('/adapters/go/keychain-diff-go')
})
