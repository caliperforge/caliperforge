import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { gated, type Run } from '../checks.ts'
import { gates, type Outside, outsideLanguage, sushi, unclone } from '../gates.ts'

function fixture(marker: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-gates-'))
  mkdirSync(join(dir, marker, '..'), { recursive: true })
  writeFileSync(join(dir, marker), '')
  return dir
}

test('D1 kotlin and swift are outside languages', () => {
  expect(outsideLanguage('kotlin')).toBe('kotlin')
  expect(outsideLanguage('swift')).toBe('swift')
})

test('D2 kotlin with no Justfile runs gradle in its folder', () => {
  expect(gates(fixture('kotlin/build.gradle.kts'), { language: 'kotlin', files: ['kotlin/src/main/kotlin/Runner.kt'] }))
    .toEqual([{ script: 'test', bin: 'gradle', args: ['installDist', 'test'], dir: 'kotlin' }])
})

test('D3 swift with no Justfile builds, then tests, in its folder', () => {
  expect(gates(fixture('swift/Package.swift'), { language: 'swift', files: ['swift/Sources/PayKit/Memo.swift'] })).toEqual([
    { script: 'build', bin: 'swift', args: ['build'], dir: 'swift' },
    { script: 'test', bin: 'swift', args: ['test'], dir: 'swift' },
  ])
})

function nested(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-gates-'))
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
  return dir
}

const PACKAGE = JSON.stringify({ scripts: { lint: 'eslint .', test: 'vitest run' } })

const ts = (src: string, file = 'ts/src/a.ts'): ReturnType<typeof gates> => gates(src, { language: 'typescript', files: [file] })

test('D1 typescript is an outside language', () => {
  expect(outsideLanguage('typescript')).toBe('typescript')
})

test('D2 D6 pnpm installs frozen, runs only defined scripts', () => {
  expect(ts(nested({ 'ts/package.json': PACKAGE, 'ts/pnpm-lock.yaml': '', 'ts/src/a.ts': '' }))).toEqual([
    { script: 'install', bin: 'pnpm', args: ['install', '--frozen-lockfile'], dir: 'ts' },
    { script: 'lint', bin: 'pnpm', args: ['run', 'lint'], dir: 'ts' },
    { script: 'test', bin: 'pnpm', args: ['run', 'test'], dir: 'ts' },
  ])
})

test('D3 workspace installs at its lockfile, runs in the package', () => {
  expect(ts(nested({ 'ts/pnpm-lock.yaml': '', 'ts/packages/mpp/package.json': PACKAGE }), 'ts/packages/mpp/src/a.ts')).toEqual([
    { script: 'install', bin: 'pnpm', args: ['install', '--frozen-lockfile'], dir: 'ts' },
    { script: 'lint', bin: 'pnpm', args: ['run', 'lint'], dir: 'ts/packages/mpp' },
    { script: 'test', bin: 'pnpm', args: ['run', 'test'], dir: 'ts/packages/mpp' },
  ])
})

test('D4 package-lock.json gives npm ci, then npm run', () => {
  expect(ts(nested({ 'ts/package.json': PACKAGE, 'ts/package-lock.json': '' }))).toEqual([
    { script: 'install', bin: 'npm', args: ['ci'], dir: 'ts' },
    { script: 'lint', bin: 'npm', args: ['run', 'lint'], dir: 'ts' },
    { script: 'test', bin: 'npm', args: ['run', 'test'], dir: 'ts' },
  ])
})

test('D5 a Justfile runs its recipes after the lockfile install', () => {
  expect(ts(nested({ 'ts/Justfile': 'lint:\n    echo lint\n\ntest:\n    echo test\n', 'ts/package.json': PACKAGE, 'ts/pnpm-lock.yaml': '' }))).toEqual([
    { script: 'install', bin: 'pnpm', args: ['install', '--frozen-lockfile'], dir: 'ts' },
    { script: 'lint', bin: 'just', args: ['--justfile', 'Justfile', 'lint'], dir: 'ts' },
    { script: 'test', bin: 'just', args: ['--justfile', 'Justfile', 'test'], dir: 'ts' },
  ])
})

const just = (script: string): ReturnType<typeof gates>[number] => ({ script, bin: 'just', args: ['--justfile', 'Justfile', script], dir: '' })

test('D1 a Justfile ts-build runs after install, before its gates', () => {
  const justfile = 'ts-install:\n    pnpm install\n\nts-build:\n    cd typescript && pnpm build\n\nts-test:\n    pnpm test\n\ntest: ts-test\n'
  expect(ts(nested({ Justfile: justfile, 'package.json': PACKAGE, 'pnpm-lock.yaml': '' }), 'typescript/src/a.ts')).toEqual([
    { script: 'install', bin: 'pnpm', args: ['install', '--frozen-lockfile'], dir: '' },
    just('ts-build'),
    just('ts-test'),
  ])
})

const POLYGLOT = {
  Justfile: 'ts-build:\n    b\n\nts-test:\n    t\n\nkt-lint:\n    l\n\nkt-test:\n    k\n\ntest: ts-test kt-test\n',
  'Package.swift': '',
  'package.json': PACKAGE,
  'pnpm-lock.yaml': '',
  'Sources/PayKit/Memo.swift': '',
  'kotlin/src/main/kotlin/Runner.kt': '',
  'typescript/src/a.ts': '',
}

test('D1 swift on a polyglot root runs swift, not the root test', () => {
  expect(gates(nested(POLYGLOT), { language: 'swift', files: ['Sources/PayKit/Memo.swift'] })).toEqual([
    { script: 'build', bin: 'swift', args: ['build'], dir: '' },
    { script: 'test', bin: 'swift', args: ['test'], dir: '' },
  ])
})

test('D2 kotlin on a polyglot root runs its kt- recipes', () => {
  expect(gates(nested(POLYGLOT), { language: 'kotlin', files: ['kotlin/src/main/kotlin/Runner.kt'] })).toEqual([just('kt-lint'), just('kt-test')])
})

test('D3 typescript on a polyglot root runs its ts- recipes', () => {
  expect(ts(nested(POLYGLOT), 'typescript/src/a.ts')).toEqual([
    { script: 'install', bin: 'pnpm', args: ['install', '--frozen-lockfile'], dir: '' },
    just('ts-build'),
    just('ts-test'),
  ])
})

test('D2 ts-build is preferred over build, and build runs alone', () => {
  const src = (justfile: string): string => nested({ Justfile: justfile, 'package.json': PACKAGE })
  expect(ts(src('build:\n    b\n\nts-build:\n    t\n\ntest:\n    x\n'), 'src/a.ts')).toEqual([just('ts-build'), just('test')])
  expect(ts(src('build:\n    b\n\ntest:\n    x\n'), 'src/a.ts')).toEqual([just('build'), just('test')])
})

test('D4 with no Justfile a package.json build script is not run', () => {
  const scripts = JSON.stringify({ scripts: { build: 'tsc', lint: 'eslint .', test: 'vitest run' } })
  expect(ts(nested({ 'ts/package.json': scripts, 'ts/pnpm-lock.yaml': '' }))).toEqual([
    { script: 'install', bin: 'pnpm', args: ['install', '--frozen-lockfile'], dir: 'ts' },
    { script: 'lint', bin: 'pnpm', args: ['run', 'lint'], dir: 'ts' },
    { script: 'test', bin: 'pnpm', args: ['run', 'test'], dir: 'ts' },
  ])
})

const LEAK = ['smoke/check_leak.py', 'tests/test_smoke_leak.py']

const py = (files: Record<string, string>, listed = LEAK): ReturnType<typeof gates> => gates(nested(files), { language: 'python', files: listed })

const ENV = ['run', '--no-project', '--with', 'ruff', '--with', 'pyright', '--with', 'pytest']

test('1181a D2 no project runs ruff, pyright, pytest on files', () => {
  expect(py({ 'pyrightconfig.json': '', 'smoke/check_leak.py': '', 'tests/test_smoke_leak.py': '' }, [...LEAK, 'smoke/gone.py', 'README.md'])).toEqual([
    { script: 'lint', bin: 'uv', args: [...ENV, 'ruff', 'check', ...LEAK], dir: '' },
    { script: 'typecheck', bin: 'uv', args: [...ENV, 'pyright', ...LEAK], dir: '' },
    { script: 'test', bin: 'uv', args: [...ENV, 'python', '-m', 'pytest'], dir: '' },
  ])
})

test('1181a D5 no listed test runs pytest; pyproject keeps its own', () => {
  expect(py({ 'pyrightconfig.json': '', 'smoke/check_leak.py': '' })).toEqual([
    { script: 'lint', bin: 'uv', args: [...ENV, 'ruff', 'check', 'smoke/check_leak.py'], dir: '' },
    { script: 'typecheck', bin: 'uv', args: [...ENV, 'pyright', 'smoke/check_leak.py'], dir: '' },
    { script: 'test', bin: 'uv', args: [...ENV, 'python', '-m', 'pytest'], dir: '' },
  ])
  expect(py({ 'pyproject.toml': '', 'smoke/check_leak.py': '', 'tests/test_smoke_leak.py': '' })).toEqual([
    { script: 'install', bin: 'uv', args: ['sync', '--all-extras'], dir: '' },
    { script: 'lint', bin: 'uv', args: ['tool', 'run', 'ruff', 'check'], dir: '' },
    { script: 'test', bin: 'uv', args: ['run', '--no-sync', 'pytest'], dir: '' },
  ])
})

test('1435 D1 D4 requirements install, no config no typecheck', () => {
  const env = [...ENV, '--with-requirements', 'requirements.txt']
  expect(py({ 'requirements.txt': 'numpy\n', 'smoke/check_leak.py': '' })).toEqual([
    { script: 'lint', bin: 'uv', args: [...env, 'ruff', 'check', 'smoke/check_leak.py'], dir: '' },
    { script: 'test', bin: 'uv', args: [...env, 'python', '-m', 'pytest'], dir: '' },
  ])
  expect(py({ 'requirements-dev.txt': '', 'requirements.txt': '', 'smoke/check_leak.py': '' }).map((g) => g.args.slice(8, 12)))
    .toEqual([0, 1].map(() => ['--with-requirements', 'requirements.txt', '--with-requirements', 'requirements-dev.txt']))
})

test('1435 D3 D5 mypy config gives mypy; bare setup.cfg gives none', () => {
  const typecheck = (files: Record<string, string>): string[] | undefined =>
    py({ ...files, 'smoke/check_leak.py': '' }).find((g) => g.script === 'typecheck')?.args
  expect(typecheck({ 'mypy.ini': '' })).toEqual([...ENV, '--with', 'mypy', 'mypy', 'smoke/check_leak.py'])
  expect(typecheck({ '.mypy.ini': '' })).toEqual([...ENV, '--with', 'mypy', 'mypy', 'smoke/check_leak.py'])
  expect(typecheck({ 'setup.cfg': '[metadata]\nname = x\n\n[mypy]\nstrict = True\n' })).toEqual([...ENV, '--with', 'mypy', 'mypy', 'smoke/check_leak.py'])
  expect(typecheck({ 'setup.cfg': '[metadata]\nname = x\n\n[mypy-numpy.*]\nignore_missing_imports = True\n' })).toBeUndefined()
})

const SUSHI = { script: 'sushi', bin: 'npx', args: ['--yes', '--package', 'fsh-sushi@3.12.0', 'sushi', '.'], dir: '' }

test('1342b D1 a root sushi-config.yaml gets the pinned sushi gate', () => {
  expect(sushi(nested({ 'sushi-config.yaml': '', 'input/fsh/a.fsh': '' }))).toEqual([SUSHI])
  expect(sushi(nested({ 'input/fsh/a.fsh': '' }))).toEqual([])
  expect(sushi(nested({ 'guide/sushi-config.yaml': '' }))).toEqual([])
})

test('1342b D2 a red sushi run refuses as sushi', () => {
  const src = nested({ 'sushi-config.yaml': '' })
  expect(gated(src, sushi(src), () => ({ ok: false, code: '1', output: 'error Unknown parent' }))).toEqual({
    script: 'sushi', command: 'npx --yes --package fsh-sushi@3.12.0 sushi .', code: '1', output: 'error Unknown parent', tests: [], retried: false,
  })
})

type Problem = [message: string, file: string, line: number]

function based(): { src: string; base: string; git: (args: string[]) => string } {
  const src = nested({ 'sushi-config.yaml': '', 'input/fsh/a.fsh': '', 'input/fsh/b.fsh': '', 'input/fsh/c.fsh': '' })
  const git = (args: string[]): string => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim()
  git(['init', '-q'])
  git(['add', '-A'])
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base'])
  return { src, base: git(['rev-parse', 'HEAD']), git }
}

const printed = (cwd: string, problems: Problem[]): string =>
  ['info  Running SUSHI', ...problems.map(([message, file, line]) => `${message}\n  File: ${join(cwd, file)}\n  Line: ${String(line)}`)].join('\n')

/** The head answers in `src`; the base, red unless `green`, anywhere else. */
function answering(src: string, head: Problem[], base: Problem[], green = false): { run: Run; cwds: string[] } {
  const cwds: string[] = []
  const run: Run = (...[, cwd]) => {
    cwds.push(cwd)
    if (cwd !== src && green) return { ok: true, output: printed(cwd, base) }
    return { ok: false, code: '20', output: printed(cwd, cwd === src ? head : base) }
  }
  return { run, cwds }
}

const PARENT: Problem = ['error Unknown parent', 'input/fsh/a.fsh', 12]

const DEPRECATED: Problem = ['warn  Deprecated code', 'input/fsh/b.fsh', 3]

const worktrees = (git: (args: string[]) => string): number => git(['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length

test('1519 D1 D6 problems already at base, at moved lines, pass', () => {
  const { src, base, git } = based()
  const { run } = answering(src, [PARENT, DEPRECATED], [['error Unknown parent', 'input/fsh/a.fsh', 4], ['warn  Deprecated code', 'input/fsh/b.fsh', 1]])
  const heard: string[] = []
  expect(gated(src, sushi(src, base), run, [], (line) => { heard.push(line) })).toBeNull()
  expect(heard).toEqual([`sushi: 2 errors and warnings, each already at ${base.slice(0, 12)}`])
  expect(worktrees(git)).toBe(1)
})

test('1519 D2 one new error refuses with only that message', () => {
  const { src, base } = based()
  const { run } = answering(src, [PARENT, ['error Missing slice', 'input/fsh/c.fsh', 7]], [PARENT])
  expect(gated(src, sushi(src, base), run)).toMatchObject({ script: 'sushi', code: '20', output: 'error Missing slice\n  File: input/fsh/c.fsh' })
})

test('1519 D3 a message twice at the head, once at base, refuses', () => {
  const { src, base } = based()
  const { run } = answering(src, [PARENT, PARENT], [PARENT])
  expect(gated(src, sushi(src, base), run)?.output).toBe('error Unknown parent\n  File: input/fsh/a.fsh')
})

test('1519 D4 no base runs sushi once and refuses on its output', () => {
  const src = nested({ 'sushi-config.yaml': '' })
  const { run, cwds } = answering(src, [PARENT], [])
  expect(gated(src, sushi(src), run)?.output).toBe(printed(src, [PARENT]))
  expect(cwds).toEqual([src])
})

test('1519 D6 a green base run leaves no worktree behind', () => {
  const { src, base, git } = based()
  const { run, cwds } = answering(src, [PARENT], [], true)
  expect(gated(src, sushi(src, base), run)?.output).toBe('error Unknown parent\n  File: input/fsh/a.fsh')
  expect(cwds).toHaveLength(2)
  expect(worktrees(git)).toBe(1)
})

test('1342b D3 sushi runs after go gates, before regenerate', () => {
  const go = (files: Record<string, string>): ReturnType<typeof gates> => gates(nested({ 'go.mod': 'module x\n', 'main.go': '', ...files }), { language: 'go', files: ['main.go'] })
  const own = go({})
  expect(own.map((g) => g.script)).toEqual(['format', 'lint', 'test'])
  const workflow = { '.github/workflows/gen.yml': 'jobs:\n  gen:\n    steps:\n      - run: |\n          go generate ./...\n          git diff --exit-code\n' }
  expect(go(workflow).slice(3).map((g) => g.script)).toEqual(['stage', 'generate', 'diff'])
  expect(go({ ...workflow, 'sushi-config.yaml': '' })).toEqual([...own, SUSHI, ...go(workflow).slice(3)])
})

test('a Go Justfile lint gate alone carries the base given', () => {
  const src = nested({ 'go/go.mod': 'module x\n', 'go/main.go': '', 'go/Justfile': 'lint:\n    staticcheck ./...\n\ntest:\n    go test ./...\n' })
  const at = (base?: string): ReturnType<typeof gates> => gates(src, { language: 'go', files: ['go/main.go'], ...(base === undefined ? {} : { base }) })
  const [lint, tested] = (['lint', 'test'] as const).map((script) => ({ script, bin: 'just', args: ['--justfile', 'Justfile', script], dir: 'go' }))
  expect(at('a'.repeat(40))).toEqual([{ ...lint, base: 'a'.repeat(40) }, tested])
  expect(at()).toEqual([lint, tested])
})

const HARNESS = { 'pyproject.toml': '', 'harness/keychain/Cargo.toml': '[package]\nname = "keychain"\n', 'harness/keychain/src/main.rs': '' }

const RS: Outside = { language: 'python', files: ['harness/keychain/src/main.rs'] }

const UV = [
  { script: 'install', bin: 'uv', args: ['sync', '--all-extras'], dir: '' },
  { script: 'lint', bin: 'uv', args: ['tool', 'run', 'ruff', 'check'], dir: '' },
  { script: 'test', bin: 'uv', args: ['run', '--no-sync', 'pytest'], dir: '' },
]

const CHROMIUM = { script: 'install', bin: 'uv', args: ['run', '--no-sync', 'playwright', 'install', 'chromium'], dir: '' }

const PLAYWRIGHT = { 'uv.lock': '[[package]]\nname = "playwright"\nversion = "1.66.1"\n' }

const PROJECT = { 'pyproject.toml': '', 'smoke/check_leak.py': '', 'tests/test_smoke_leak.py': '' }

test('a lock naming playwright installs chromium after uv sync', () => {
  expect(py({ ...PROJECT, ...PLAYWRIGHT })).toEqual([UV[0], CHROMIUM, ...UV.slice(1)])
  for (const lock of [{ 'uv.lock': '[[package]]\nname = "pytest-playwright"\n' }, { 'uv.lock': '[[package]]\nname = "pytest"\n' }, {}]) {
    expect(py({ ...PROJECT, ...lock })).toEqual(UV)
  }
})

test('a Justfile home installs chromium right after just install', () => {
  const justfile = 'install:\n    uv sync\n\nlint:\n    l\n\ntest:\n    t\n'
  expect(py({ ...PROJECT, ...PLAYWRIGHT, Justfile: justfile })).toEqual([just('install'), CHROMIUM, just('lint'), just('test')])
})

const cargo = (script: string, args: string[]): ReturnType<typeof gates>[number] => ({ script, bin: 'cargo', args, dir: 'harness/keychain', language: 'rust' })

const CARGO = [cargo('format', ['fmt', '--all', '--', '--check']), cargo('lint', ['clippy', '--all-targets', '--', '-D', 'warnings']), cargo('build', ['build'])]

const checkout = (ref = ''): Record<string, string> => ({
  '.github/workflows/keychain-307.yml': `jobs:\n  k:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          repository: o/k\n          path: keychain\n${ref}`,
})

const clone = (args: string[]): ReturnType<typeof gates>[number] => ({ script: 'clone', bin: 'git', args, dir: '', language: 'rust' })

test('a .rs file on a python plan gets cargo gates in its crate', () => {
  expect(gates(nested(HARNESS), RS, [], RS.files)).toEqual([...UV, ...CARGO])
  expect(gates(nested({ ...HARNESS, ...checkout() }), { language: 'python', files: ['ledger/rig.py'] })).toEqual(UV)
})

const MODULES = {
  'pyproject.toml': '', 'go/core/go.mod': 'module c\n', 'go/core/signature.go': '', 'go/core/signature_test.go': '',
  'go/signers/vault/go.mod': 'module v\n', 'go/signers/vault/vault.go': '', 'go/loose/x.go': '',
}

const go = (dir: string): ReturnType<typeof gates> => [
  { script: 'format', bin: 'gofmt', args: ['-l', '.'], quiet: true, dir, language: 'go' },
  { script: 'lint', bin: 'go', args: ['vet', './...'], dir, language: 'go' },
  { script: 'build', bin: 'go', args: ['build', './...'], dir, language: 'go' },
  { script: 'test', bin: 'go', args: ['test', '-race', './...'], dir, language: 'go' },
]

const stranger = (src: string, touched: string[], files = touched): ReturnType<typeof gates> =>
  gates(src, { language: 'python', files: ['ledger/rig.py', ...files] }, [], touched)

test("a stranger's touched .go gets go gates in its module", () => {
  const src = nested(MODULES)
  expect(stranger(src, ['go/core/signature.go', 'go/core/signature_test.go'])).toEqual([...UV, ...go('go/core')])
  expect(stranger(src, ['go/core/signature.go', 'go/signers/vault/vault.go'])).toEqual([...UV, ...go('go/core'), ...go('go/signers/vault')])
  expect(stranger(src, ['go/loose/x.go', 'go/core/gone.go'])).toEqual(UV)
  expect(stranger(src, [], ['go/core/signature.go'])).toEqual(UV)
  expect(gates(src, { language: 'go', files: ['go/core/signature.go'] }, [], ['go/core/signature.go']).filter((g) => g.language === 'go')).toEqual([])
})

test('a red go test -race names its module', () => {
  const src = nested(MODULES)
  const run: Run = (...[args, , bin]) => (bin === 'go' && args[0] === 'test' ? { ok: false, code: '1', output: 'FAIL' } : { ok: true, output: '' })
  expect(gated(src, stranger(src, ['go/core/signature.go']), run)).toMatchObject({ script: 'test', command: 'go test -race ./... (in go/core/)', code: '1' })
})

test('a listed .rs the diff leaves alone gets no cargo or clone', () => {
  const runner = 'kotlin/src/main/kotlin/Runner.kt'
  const kotlin = gates(nested({ ...HARNESS, ...checkout(), 'kotlin/build.gradle.kts': '', [runner]: '', 'rust/Cargo.toml': '[package]\nname = "x"\n', 'rust/src/transaction_util.rs': '' }),
    { language: 'kotlin', files: [runner, 'rust/src/transaction_util.rs'] }, [], [runner])
  expect(kotlin).toEqual([{ script: 'test', bin: 'gradle', args: ['installDist', 'test'], dir: 'kotlin' }])
  expect(gates(nested({ ...HARNESS, ...checkout() }), { language: 'python', files: ['ledger/rig.py', ...RS.files] }, [], ['ledger/rig.py'])).toEqual(UV)
})

test('a workflow checkout is cloned first, at its ref, once', () => {
  expect(gates(nested({ ...HARNESS, ...checkout('          ref: v1\n') }), RS, [], RS.files).slice(3))
    .toEqual([clone(['clone', 'https://github.com/o/k', 'keychain']), clone(['-C', 'keychain', 'checkout', 'v1']), ...CARGO])
  expect(gates(nested({ ...HARNESS, ...checkout() }), RS, [], RS.files).slice(3)).toEqual([clone(['clone', 'https://github.com/o/k', 'keychain']), ...CARGO])
  expect(gates(nested({ ...HARNESS, ...checkout('          ref: v1\n'), 'keychain/rust/Cargo.toml': '' }), RS, [], RS.files).slice(3)).toEqual(CARGO)
})

test('unclone removes a checkout path only when git cloned it', () => {
  const cloned = nested({ ...HARNESS, ...checkout(), 'keychain/.git/HEAD': '' })
  const committed = nested({ ...HARNESS, ...checkout(), 'keychain/rust/Cargo.toml': '' })
  unclone(cloned)
  unclone(committed)
  expect(existsSync(join(cloned, 'keychain'))).toBe(false)
  expect(existsSync(join(committed, 'keychain/rust/Cargo.toml'))).toBe(true)
  expect(gates(committed, RS, [], RS.files).slice(3)).toEqual(CARGO)
})

test('unclone leaves a checkout path at or above the checkout', () => {
  const step = (path: string): string => `      - uses: actions/checkout@v4\n        with:\n          repository: o/k\n          path: ${path}\n`
  const workflow = { '.github/workflows/k.yml': `jobs:\n  k:\n    steps:\n${step('.')}${step("''")}${step('..')}`, '.git/HEAD': '' }
  const outer = nested({ '.git/HEAD': '', ...Object.fromEntries(Object.entries({ ...HARNESS, ...workflow }).map(([p, b]) => [`src/${p}`, b])) })
  const src = join(outer, 'src')
  unclone(src)
  expect(existsSync(join(src, '.git/HEAD'))).toBe(true)
  expect(existsSync(join(outer, '.git/HEAD'))).toBe(true)
  expect(Object.keys(HARNESS).every((p) => existsSync(join(src, p)))).toBe(true)
})

test('a red clippy on a harness crate refuses as lint', () => {
  const src = nested(HARNESS)
  const run: Run = (...[args, , bin]) => (bin === 'cargo' && args[0] === 'clippy' ? { ok: false, code: '101', output: 'error: unused' } : { ok: true, output: '' })
  expect(gated(src, gates(src, RS, [], RS.files), run)).toMatchObject({ script: 'lint', command: 'cargo clippy --all-targets -- -D warnings (in harness/keychain/)', code: '101' })
})

const CRATE = { 'prototypes/x/Cargo.toml': '[package]\nname = "x"\n', 'prototypes/x/src/lib.rs': '' }

const OURS: Outside = { language: 'rust', files: ['prototypes/x/src/lib.rs'], ours: true }

test('our own crate gets format, clippy, test in its folder', () => {
  const at = (script: string, args: string[]): ReturnType<typeof gates>[number] => ({ script, bin: 'cargo', args, dir: 'prototypes/x' })
  expect(gates(nested(CRATE), OURS)).toEqual([at('format', ['fmt', '--all', '--', '--check']), at('lint', ['clippy', '--all-targets', '--', '-D', 'warnings']),
    at('test', ['test', '-p', 'x', '--', '--test-threads=4'])])
})

test('a red clippy on our own crate refuses before test', () => {
  const src = nested(CRATE)
  const ran: string[] = []
  const run: Run = (...[args, , bin]) => {
    ran.push(args[0] ?? '')
    return bin === 'cargo' && args[0] === 'clippy' ? { ok: false, code: '101', output: 'error: unused' } : { ok: true, output: '' }
  }
  expect(gated(src, gates(src, OURS), run)).toMatchObject({ script: 'lint', command: 'cargo clippy --all-targets -- -D warnings (in prototypes/x/)', code: '101' })
  expect(ran).not.toContain('test')
})

const KEYCHAIN = {
  'settings.gradle.kts': '', gradlew: '', 'go.mod': 'module x\n',
  'adapters/kotlin/build.gradle.kts': '', 'adapters/kotlin/adapter_test.go': '', 'adapters/kotlin/src/main/kotlin/Adapter.kt': '',
}

const ADAPTER = 'adapters/kotlin/src/main/kotlin/Adapter.kt'

const WRAPPED = [
  { script: 'build', bin: './gradlew', args: [':adapters:kotlin:installDist', 'check'], dir: '' },
  { script: 'test', bin: 'go', args: ['test', './adapters/kotlin/'], dir: '' },
]

const kt = (files: Record<string, string>, listed = [ADAPTER]): ReturnType<typeof gates> => gates(nested(files), { language: 'kotlin', files: listed })

test('a Gradle root above runs its wrapper, then go test', () => {
  expect(kt(KEYCHAIN)).toEqual(WRAPPED)
  expect(kt(KEYCHAIN, ['settings.gradle.kts', 'adapters/kotlin/build.gradle.kts', ADAPTER])).toEqual(WRAPPED)
})

test('a red ./gradlew stops before go test', () => {
  const src = nested(KEYCHAIN)
  const bins: string[] = []
  const run: Run = (...[, , bin]) => {
    bins.push(bin ?? '')
    return bin === './gradlew' ? { ok: false, code: '1', output: 'BUILD FAILED' } : { ok: true, output: '' }
  }
  expect(gated(src, gates(src, { language: 'kotlin', files: [ADAPTER] }), run)).toMatchObject({ script: 'build', command: './gradlew :adapters:kotlin:installDist check', code: '1' })
  expect(bins).toEqual(['./gradlew'])
})

const without = (path: string): Record<string, string> => Object.fromEntries(Object.entries(KEYCHAIN).filter(([p]) => p !== path))

test('no wrapper root, or a root project, keeps gradle', () => {
  expect(kt(without('gradlew'))).toEqual([{ script: 'test', bin: 'gradle', args: ['installDist', 'test'], dir: 'adapters/kotlin' }])
  expect(kt({ 'settings.gradle.kts': '', gradlew: '', 'build.gradle.kts': '', 'src/main/kotlin/A.kt': '' }, ['src/main/kotlin/A.kt']))
    .toEqual([{ script: 'test', bin: 'gradle', args: ['installDist', 'test'], dir: '' }])
  expect(kt(without('adapters/kotlin/adapter_test.go'))).toEqual(WRAPPED.slice(0, 1))
})

test('single-word //go:build lines become sorted -tags', () => {
  const tagged = (bodies: Record<string, string>): ReturnType<typeof gates> =>
    kt({ ...KEYCHAIN, ...Object.fromEntries(Object.entries(bodies).map(([n, b]) => [`adapters/kotlin/${n}`, b])) })
  const go = (args: string[]): typeof WRAPPED => [...WRAPPED.slice(0, 1), { script: 'test', bin: 'go', args, dir: '' }]
  expect(tagged({ 'adapter_test.go': '//go:build adapters\n\npackage kotlin\n' })).toEqual(go(['test', '-tags', 'adapters', './adapters/kotlin/']))
  expect(tagged({ 'adapter_test.go': '//go:build b\n', 'a.go': '//go:build a\n', 'c.go': '//go:build b\n' })).toEqual(go(['test', '-tags', 'a,b', './adapters/kotlin/']))
  expect(tagged({ 'adapter_test.go': '//go:build !windows\n', 'a.go': '//go:build linux && adapters\n' })).toEqual(WRAPPED)
  expect(kt(KEYCHAIN)).toEqual(WRAPPED)
})

test('D6 no lockfile: no install gate, npm runs the scripts', () => {
  expect(ts(nested({ 'ts/package.json': PACKAGE }))).toEqual([
    { script: 'lint', bin: 'npm', args: ['run', 'lint'], dir: 'ts' },
    { script: 'test', bin: 'npm', args: ['run', 'test'], dir: 'ts' },
  ])
})
