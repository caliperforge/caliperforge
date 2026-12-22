import { existsSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { browsers, loose } from './loose.ts'
import { lockfile, nodeGates } from './node.ts'
import { home, recipes, tested } from './recipes.ts'
import { checkouts, steps, workflows } from './workflows.ts'
import { polyglot, wrapped } from './wrapped.ts'

export { checkouts }

/** A language whose builder holds its own shell and brief-files fence on a stranger's repo. */
const OUTSIDE_LANGUAGES = ['rust', 'python', 'ruby', 'go', 'php', 'lua', 'kotlin', 'swift', 'typescript'] as const

export type OutsideLanguage = (typeof OUTSIDE_LANGUAGES)[number]

export function outsideLanguage(language: string | null): OutsideLanguage | null {
  return OUTSIDE_LANGUAGES.find((l) => l === language) ?? null
}

export interface Outside {
  language: OutsideLanguage
  /** The brief's files, repo-relative: the first one in the language finds the folder its gates run in. */
  files: string[]
  base?: string
  /** A ruling's cargo args, one list per command, which replace the crate-wide `cargo test`. */
  tests?: string[][]
  ours?: true
}

export interface Gate {
  script: string
  bin: string
  args: string[]
  /** Repo-relative folder the gate runs in; '' is the checkout's root. */
  dir: string
  quiet?: boolean
  /** The sha a red run is re-run at: only what that run did not print refuses. */
  base?: string
  language?: OutsideLanguage
}

interface Raw {
  script: string
  bin: string
  args: string[]
  quiet?: boolean
}

interface Recipe {
  /** Files at a folder that make it the language's home. */
  markers: RegExp
  install: Raw | null
  /** Justfile recipes upstream runs as its gates, in order; each is used only when the Justfile defines it. */
  recipes: string[]
  /** Justfile recipes that build the language, by preference; only the first the Justfile defines runs, after install. */
  build?: string[]
  /** What runs where the folder ships no Justfile. */
  raw: Raw[]
}

export const RECIPES: Record<Exclude<OutsideLanguage, 'rust'>, Recipe> = {
  python: {
    markers: /^pyproject\.toml$/,
    install: { script: 'install', bin: 'uv', args: ['sync', '--all-extras'] },
    recipes: ['lint', 'typecheck', 'test'],
    raw: [{ script: 'lint', bin: 'uv', args: ['tool', 'run', 'ruff', 'check'] }, { script: 'test', bin: 'uv', args: ['run', '--no-sync', 'pytest'] }],
  },
  ruby: {
    markers: /^Gemfile$/,
    install: { script: 'install', bin: 'bundle', args: ['install'] },
    recipes: ['lint', 'test'],
    raw: [{ script: 'test', bin: 'bundle', args: ['exec', 'rake', 'test'] }],
  },
  go: {
    markers: /^go\.mod$/,
    install: null,
    recipes: ['lint', 'test'],
    raw: [
      { script: 'format', bin: 'gofmt', args: ['-s', '-l', '.'], quiet: true },
      { script: 'lint', bin: 'go', args: ['vet', './...'] },
      { script: 'test', bin: 'go', args: ['test', './...'] },
    ],
  },
  php: {
    markers: /^composer\.json$/,
    install: { script: 'install', bin: 'composer', args: ['install', '--no-interaction', '--no-progress'] },
    recipes: ['lint', 'test'],
    raw: [{ script: 'test', bin: 'composer', args: ['test'] }],
  },
  lua: {
    markers: /\.rockspec$/,
    install: null,
    recipes: ['lint', 'test'],
    raw: [{ script: 'lint', bin: 'luacheck', args: ['.'] }, { script: 'test', bin: 'busted', args: [] }],
  },
  kotlin: {
    markers: /^build\.gradle\.kts$/,
    install: null,
    recipes: ['lint', 'test'],
    raw: [{ script: 'test', bin: 'gradle', args: ['installDist', 'test'] }],
  },
  swift: {
    markers: /^Package\.swift$/,
    install: null,
    recipes: ['lint', 'test'],
    raw: [{ script: 'build', bin: 'swift', args: ['build'] }, { script: 'test', bin: 'swift', args: ['test'] }],
  },
  typescript: {
    markers: /^package\.json$/,
    install: null,
    recipes: ['lint', 'typecheck', 'test'],
    build: ['ts-build', 'build'],
    raw: [],
  },
}

const PREFIX: Record<OutsideLanguage, string> = { rust: 'rs-', python: 'py-', ruby: 'rb-', go: 'go-', php: 'php-', lua: 'lua-', kotlin: 'kt-', swift: 'swift-', typescript: 'ts-' }

const JUSTFILE = 'Justfile'

/** What step 3 runs on an outside plan: install, then the gates upstream runs, in the language's own folder, then cargo's on a crate the diff touches, then on our own repos the Go and Kotlin gates of touched files in those other languages and on other owners' repos the Go gates of touched `.go` files, then SUSHI and its workflows' regenerate-and-diff steps at the root. */
export function gates(src: string, outside: Outside, excused: string[] = [], touched: string[] = []): Gate[] {
  return [...own(src, outside, excused).map((g) => (outside.language !== 'rust' && outside.base !== undefined && g.script.endsWith('lint') ? { ...g, base: outside.base } : g)), ...harnessed(src, outside, touched), ...polyglot(src, outside, touched), ...sushi(src, outside.base), ...regenerated(src)]
}

const SUSHI = 'fsh-sushi@3.12.0'

/** pytest's exit when it collects no tests, as on a repo whose own runner script names its test files. */
const UNCOLLECTED = '5'

const RUNNERS = ['run_tests.sh']

/** A loose python env names `pytest` on every gate's `--with`, so only the `test` gate is read. */
export function waived(src: string, gate: Gate, code: string, said?: (line: string) => void): boolean {
  const runner = gate.script === 'test' && gate.args.includes('pytest') && code === UNCOLLECTED
    ? RUNNERS.find((r) => existsSync(join(src, gate.dir, r)) || existsSync(join(src, r))) : undefined
  if (runner !== undefined) said?.(`pytest collected no tests (exit ${UNCOLLECTED}); ${runner} runs this repo's tests`)
  return runner !== undefined
}

export function sushi(src: string, base?: string): Gate[] {
  return existsSync(join(src, 'sushi-config.yaml'))
    ? [{ script: 'sushi', bin: 'npx', args: ['--yes', '--package', SUSHI, 'sushi', '.'], dir: '', ...(base === undefined ? {} : { base }) }] : []
}

function own(src: string, outside: Outside, excused: string[]): Gate[] {
  if (outside.language === 'rust') return rust(src, outside, excused)
  const recipe = RECIPES[outside.language]
  const near = home(src, first(outside), (name) => name === JUSTFILE || recipe.markers.test(name))
  const found = recipes(join(src, near, JUSTFILE))
  const prefix = PREFIX[outside.language]
  const theirs = ![...(found ?? [])].some((n) => n.startsWith(prefix)) && [...(found ?? [])].some((n) => Object.values(PREFIX).some((p) => n.startsWith(p)))
  const { dir, defined } = theirs ? { dir: home(src, first(outside), (name) => recipe.markers.test(name)), defined: null } : { dir: near, defined: found }
  if (outside.language === 'python' && defined === null && !existsSync(join(src, dir, 'pyproject.toml'))) return loose(src, outside.files)
  const node = outside.language === 'typescript' ? nodeGates(src, dir, home(src, join(dir, 'package.json'), lockfile), recipe.recipes) : null
  const install = node?.install ?? (recipe.install === null ? [] : [{ ...recipe.install, dir }]), browser = outside.language === 'python' ? browsers(src, dir) : []
  if (defined === null) return [...install, ...browser, ...(node?.raw ?? (outside.language === 'kotlin' ? wrapped(src, dir) : null) ?? recipe.raw.map((r) => ({ ...r, dir })))]
  const just = (script: string): Gate => ({ script, bin: 'just', args: ['--justfile', JUSTFILE, script], dir })
  const build = recipe.build?.find((r) => defined.has(r))
  return [...(defined.has('install') ? [just('install')] : install), ...browser, ...(build === undefined ? [] : [just(build)]), ...recipe.recipes.map((r) => (defined.has(prefix + r) ? prefix + r : r)).filter((r) => defined.has(r)).map(just)]
}

function first(outside: Outside): string {
  return outside.files.find((f) => languageHint(f, outside.language)) ?? outside.files[0] ?? ''
}

const EXT: Record<OutsideLanguage, RegExp> = {
  rust: /\.rs$/, python: /\.py$/, ruby: /\.rb$/, go: /\.go$/, php: /\.php$/, lua: /\.lua$/, kotlin: /\.kt$/, swift: /\.swift$/,
  typescript: /\.[cm]?tsx?$/,
}

function languageHint(path: string, language: OutsideLanguage): boolean {
  return EXT[language].test(path) || path.startsWith(`${language}/`)
}

/**
 * The format check their CI runs, read off `.github/workflows`, at the workspace root; then the tests of
 * the crates the brief touches, never the whole workspace, which on surfpool is minutes of build. The tests run
 * once per `cargo test` line in their CI, with that line's features where the crate declares them:
 * surfpool's `ignore_tests_ci`
 * is what keeps its mainnet-fetching tests off a runner. A feature named for a service their CI starts
 * (surfpool's `postgres`) is left off, as this host runs no such service, and so is a `--no-default-features` line
 * naming no feature the crate declares. Their own `rust-test` recipe replaces those lines.
 */
function rust(src: string, outside: Outside, excused: string[]): Gate[] {
  const own = outside.files.filter((f) => f.endsWith('.rs'))
  const root = workspace(src, own[0] ?? outside.files[0] ?? '')
  const format: Gate = { script: 'format', bin: 'cargo', args: formatLine(src), dir: root, ...(outside.base === undefined ? {} : { base: outside.base }) }
  if (outside.tests !== undefined) return [format, ...outside.tests.map((args) => ({ script: args[0] === 'clippy' ? 'lint' : 'test', bin: 'cargo', args, dir: root }))]
  const lint: Gate[] = outside.ours === true ? [{ script: 'lint', bin: 'cargo', args: ['clippy', '--all-targets', '--', '-D', 'warnings'], dir: root }] : []
  const theirs = tested(src, own).map((gate) => ({ ...gate, ...(outside.base === undefined ? {} : { base: outside.base }) }))
  if (theirs.length > 0) return [format, ...lint, ...theirs]
  const crates = unique(own.map((f) => crate(src, f)).filter((c): c is Crate => c !== null))
  const through = excused.some((span) => crates.some((c) => c.name === /^-p (\S+)/.exec(span)?.[1]))
  return [format, ...lint, ...featureArgs(crates, ciFeatures(src)).map((features) => ({ script: 'test', bin: 'cargo', args: ['test', ...crates.flatMap((c) => ['-p', c.name]),
    ...features, ...(through ? ['--no-fail-fast'] : []), '--', '--test-threads=4'], dir: root, ...(outside.base === undefined ? {} : { base: outside.base }) }))]
}

function featureArgs(crates: Crate[], sets: FeatureSet[]): string[][] {
  const args = sets.map(({ features, bare }) => {
    const named = crates.flatMap((c) => features.filter((f) => c.features.has(f)).map((f) => `${c.name}/${f}`))
    return named.length === 0 ? [] : [...(bare ? ['--no-default-features'] : []), '--features', named.join(',')]
  }).filter((a) => a.length > 0)
  return args.length === 0 ? [[]] : args.filter((a, at) => args.findIndex((b) => b.join(' ') === a.join(' ')) === at)
}

interface Crate {
  name: string
  features: Set<string>
}

interface FeatureSet { features: string[]; bare: boolean }

function unique(crates: Crate[]): Crate[] {
  return crates.filter((c, at) => crates.findIndex((d) => d.name === c.name) === at)
}

/** A `.rs` file the diff touches on another language's plan: cargo's gates in its workspace, after the repos its workflows check out beside it. */
function harnessed(src: string, outside: Outside, touched: string[]): Gate[] {
  const rs = touched.find((f) => f.endsWith('.rs'))
  if (outside.language === 'rust' || rs === undefined) return []
  const clones = checkouts(src).filter((c) => !existsSync(join(src, c.path))).flatMap((c): Gate[] => [
    { script: 'clone', bin: 'git', args: ['clone', `https://github.com/${c.repository}`, c.path], dir: '', language: 'rust' },
    ...(c.ref === undefined ? [] : [{ script: 'clone', bin: 'git', args: ['-C', c.path, 'checkout', c.ref], dir: '', language: 'rust' as const }]),
  ])
  const dir = workspace(src, rs)
  const cargo = (script: string, args: string[]): Gate => ({ script, bin: 'cargo', args, dir, language: 'rust' })
  return [...clones, { ...cargo('format', formatLine(src)), ...(outside.base === undefined ? {} : { base: outside.base }) }, cargo('lint', ['clippy', '--all-targets', '--', '-D', 'warnings']), cargo('build', ['build'])]
}

/** Removes each checkout path inside `src` a `git clone` made: a folder their repo commits has no `.git`, and a submodule's `.git` is a file. */
export function unclone(src: string): void {
  for (const rel of checkouts(src).map(({ path }) => relative(src, join(src, path)))) {
    if (rel !== '' && !rel.startsWith('..') && existsSync(join(src, rel, '.git', 'HEAD'))) rmSync(join(src, rel), { recursive: true, force: true })
  }
}

/** `npm()` spawns without a shell, so a line needing one cannot become a gate. */
export const SHELL = /&&|[|;$`<>]/

/** Each workflow step that runs a generator then `git diff --exit-code`, at the root. */
function regenerated(src: string): Gate[] {
  return steps(src).flatMap((step) => regenerate(step.run ?? ''))
}

/** Staged first: the builder's change is uncommitted, and the diff must show only what the generator rewrote. */
function regenerate(run: string): Gate[] {
  const lines = run.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'))
  const used = lines.slice(0, lines.findIndex((l) => l.startsWith('git diff --exit-code')) + 1)
  if (used.length < 2 || used.some((l) => SHELL.test(l))) return []
  const generate = used.slice(0, -1).map((line): Gate => {
    const [bin = '', ...args] = line.split(/\s+/)
    return { script: 'generate', bin, args, dir: '' }
  })
  const [, ...diff] = (used.at(-1) ?? '').split(/\s+/)
  return [{ script: 'stage', bin: 'git', args: ['add', '-A'], dir: '' }, ...generate, { script: 'diff', bin: 'git', args: diff, dir: '' }]
}

const FMT = /\bcargo((?:[ \t]+\+[\w.-]+)?[ \t]+fmt\b[^\n'"#]*)/

export function formatLine(src: string): string[] {
  const found = workflows(src).map((text) => FMT.exec(text)?.[1]).find((line) => line?.includes('--check') === true)
  return found === undefined ? ['fmt', '--all', '--', '--check'] : found.trim().split(/\s+/)
}

const TEST_LINE = /\bcargo[ \t]+test\b[^\n]*/g

const FEATURES = /(?:--features|-F)(?:[ \t]+|=)(?:"([^"]*)"|'([^']*)'|(\S+))/g

/** Each `cargo test` line's features in their workflows, in order, less those named for a service the CI starts. */
export function ciFeatures(src: string): FeatureSet[] {
  const texts = workflows(src)
  const services = new Set(texts.flatMap((t) => [...t.matchAll(/^\s+image:\s*["']?([\w.-]+)/gm)].map((m) => m[1] ?? '')))
  const sets = texts.flatMap((t) => [...t.matchAll(TEST_LINE)].map(([line]) => ({ features: [...new Set([...line.matchAll(FEATURES)]
    .flatMap((m) => (m[1] ?? m[2] ?? m[3] ?? '').split(/[\s,]+/)))].filter((f) => f !== '' && !services.has(f)), bare: /--no-default-features\b/.test(line) })))
    .filter((s) => s.features.length > 0 || s.bare)
  return sets.filter((s, at) => sets.findIndex((o) => JSON.stringify(o) === JSON.stringify(s)) === at)
}

/** The topmost folder on the file's path that holds a Cargo.toml: `cargo fmt --all` reads the whole workspace from there. */
function workspace(src: string, file: string): string {
  let found = ''
  let dir = dirname(file)
  for (;;) {
    const rel = dir === '.' ? '' : dir
    if (existsSync(join(src, rel, 'Cargo.toml'))) found = rel
    if (rel === '') return found
    dir = dirname(dir)
  }
}

/** The package the file compiles in: the nearest Cargo.toml above it that names one, with the features it declares. */
function crate(src: string, file: string): Crate | null {
  let dir = dirname(file)
  for (;;) {
    const rel = dir === '.' ? '' : dir
    const path = join(src, rel, 'Cargo.toml')
    const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
    const name = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/m.exec(text)?.[1]
    if (name !== undefined) return { name, features: declared(text) }
    if (rel === '') return null
    dir = dirname(dir)
  }
}

function declared(toml: string): Set<string> {
  const block = /^\[features\]\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml)?.[1] ?? ''
  return new Set([...block.matchAll(/^([\w-]+)\s*=/gm)].map((m) => m[1] ?? ''))
}
