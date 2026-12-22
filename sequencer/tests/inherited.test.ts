import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { gated, type Run } from '../checks.ts'
import type { Gate } from '../gates.ts'
import { fresh, problems } from '../inherited.ts'

const LAB = 'input/fsh/profiles/observation-lab.fsh'

const PREFIX = '../../../../../cf_v2/.cf/work/1438/src/'

function nested(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-inherited-test-'))
  for (const path of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), '')
  }
  return dir
}

const said = (file: string, message = 'error Cardinality of code is 1..1'): string => `${message}\n  File: ${file}\n  Line: 3`

test.each([
  { shape: 'absolute under cwd', file: (cwd: string) => join(cwd, LAB) },
  { shape: 'npx-relative', file: () => PREFIX + LAB },
  { shape: 'under a temp worktree', file: () => `/private/var/folders/xy/T/cf-inherited-x/tree/${LAB}` },
])('D1 $shape is keyed on the checkout', ({ file }) => {
  const cwd = nested([LAB])
  expect(problems(said(file(cwd)), cwd)).toEqual([`error Cardinality of code is 1..1\n  File: ${LAB}`])
})

test('D2 a File: with no part under cwd is kept as printed', () => {
  expect(problems(said('../../elsewhere/gone.fsh'), nested([]))).toEqual(['error Cardinality of code is 1..1\n  File: ../../elsewhere/gone.fsh'])
})

test('D5 a suffix holding .. never keys a path outside cwd', () => {
  const root = nested(['outside.fsh', 'tree/x'])
  expect(problems(said('gone/../outside.fsh'), join(root, 'tree'))).toEqual(['error Cardinality of code is 1..1\n  File: gone/../outside.fsh'])
})

const MISSING = 'error Missing slice'

function based(files = ['sushi-config.yaml', LAB, 'input/fsh/b.fsh']): { src: string; base: string } {
  const src = nested(files)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim()
  git(['init', '-q'])
  git(['add', '-A'])
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base'])
  return { src, base: git(['rev-parse', 'HEAD']) }
}

const atBase: Run = (...[, cwd]) => ({ ok: false, code: '20', output: [said(join(cwd, LAB)), said(join(cwd, 'input/fsh/b.fsh'), MISSING)].join('\n') })

const gate = (base: string): Gate => ({ script: 'sushi', bin: 'npx', args: [], dir: '', base })

test('D3 errors at base under another prefix pass', () => {
  const { src, base } = based()
  expect(fresh(src, gate(base), [said(PREFIX + LAB), said(`${PREFIX}input/fsh/b.fsh`, MISSING)].join('\n'), atBase)).toEqual([])
})

test('D4 one error the head adds is the only key returned', () => {
  const { src, base } = based()
  const head = [said(PREFIX + LAB), said(`${PREFIX}input/fsh/b.fsh`, MISSING), said(PREFIX + LAB, 'error Unknown parent')].join('\n')
  expect(fresh(src, gate(base), head, atBase)).toEqual([`error Unknown parent\n  File: ${LAB}`])
})

const VERIFY = 'paykit/adapters/x402/verify_test.go'

const UNUSED = 'const sampleClientSig is unused (U1000)'

const at = (line: number, message = UNUSED, file = VERIFY): string => `${file}:${String(line)}:7: ${message}\n`

/** `just lint` in `go/` answers `head` in `src` and `base` in any other tree, each between the recipe's echo and its error; null is green. */
function linting(src: string, head: string, base: string | null): { run: Run; cwds: string[] } {
  const cwds: string[] = []
  const run: Run = (...[, cwd]) => {
    cwds.push(cwd)
    const out = cwd === join(src, 'go') ? head : base
    return out === null ? { ok: true, output: '' } : { ok: false, code: '1', output: `go vet ./...\n${out}error: recipe \`lint\` failed on line 3 with exit code 1\n` }
  }
  return { run, cwds }
}

const lint = (base?: string): Gate => ({ script: 'lint', bin: 'just', args: ['--justfile', 'Justfile', 'lint'], dir: 'go', ...(base === undefined ? {} : { base }) })

function repo(): { src: string; base: string; worktrees: () => number } {
  const { src, base } = based(['go/go.mod', 'go/main.go', `go/${VERIFY}`])
  return { src, base, worktrees: () => execFileSync('git', ['worktree', 'list'], { cwd: src, encoding: 'utf8' }).trim().split('\n').length }
}

test('lint red only outside the diff and at base passes, said', () => {
  const { src, base, worktrees } = repo()
  const heard: string[] = []
  expect(gated(src, [lint(base)], linting(src, at(702), `./${at(690)}`).run, [], (line) => { heard.push(line) }, ['go/main.go'])).toBeNull()
  expect(heard).toEqual([`just --justfile Justfile lint: go/${VERIFY} already fail at base ${base.slice(0, 12)}, outside the diff`])
  expect(worktrees()).toBe(1)
})

test('lint red in a touched file refuses without a base run', () => {
  const { src, base } = repo()
  const { run, cwds } = linting(src, at(702), at(702))
  expect(gated(src, [lint(base)], run, [], undefined, [`go/${VERIFY}`])?.output).toContain(at(702))
  expect(cwds).toEqual([join(src, 'go')])
})

test('lint red outside the diff refuses unless base prints it', () => {
  const { src, base, worktrees } = repo()
  for (const [head, there] of [[at(702), null], [at(702), at(702, 'func other is unused (U1000)')], [at(702) + at(9, 'x declared and not used', 'main.go'), at(702)]] as const) {
    const { run, cwds } = linting(src, head, there)
    expect(gated(src, [lint(base)], run, [], undefined, [])).toMatchObject({ script: 'lint', code: '1' })
    expect(cwds).toHaveLength(2)
  }
  expect(worktrees()).toBe(1)
})

test('lint red with no finding line or no base skips base', () => {
  const { src, base } = repo()
  const listed = linting(src, 'main.go\n', 'main.go\n')
  expect(gated(src, [lint(base)], listed.run)).toMatchObject({ script: 'lint' })
  const unbased = linting(src, at(702), at(702))
  expect(gated(src, [lint()], unbased.run)).toMatchObject({ script: 'lint' })
  expect([...listed.cwds, ...unbased.cwds]).toEqual([join(src, 'go'), join(src, 'go')])
})
