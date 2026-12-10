import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { walk } from '../checks/tree.ts'
import { type Gate, type Outside, RECIPES } from './gates.ts'
import { home } from './recipes.ts'

const rooted = (here: string): boolean => existsSync(join(here, 'settings.gradle.kts')) && existsSync(join(here, 'gradlew'))

const tested = (here: string): boolean => readdirSync(here).some((n) => n.endsWith('_test.go'))

const tags = (here: string): string[] => [...new Set(readdirSync(here).filter((n) => n.endsWith('.go'))
  .flatMap((n) => [...readFileSync(join(here, n), 'utf8').matchAll(/^\/\/go:build[ \t]+(\w+)[ \t]*$/gm)].map((m) => String(m[1]))))].sort()

const ADAPTERS = /^\/\/go:build[^\n]*(?<![!\w])adapters(?!\w)/m

const behind = (path: string): boolean => path.endsWith('_test.go') && existsSync(path) && ADAPTERS.test(readFileSync(path, 'utf8'))

/** The Gradle root above `dir` and the wrapper task that installs it, or null when no root holds it. */
function install(src: string, dir: string): { root: string; task: string } | null {
  if (dir === '') return null
  const root = home(src, dir, (name, here) => name === 'gradlew' && rooted(here))
  return rooted(join(src, root)) ? { root, task: `:${relative(root, dir).split('/').join(':')}:installDist` } : null
}

/** A Kotlin project under a Gradle root above it: the root's wrapper builds and checks it, then `go test` runs the folder's Go tests. */
export function wrapped(src: string, dir: string): Gate[] | null {
  const at = install(src, dir)
  if (at === null) return null
  const mod = home(src, join(dir, 'go.mod'), (name) => name === 'go.mod')
  const go = tested(join(src, dir)) && existsSync(join(src, mod, 'go.mod'))
  const t = go ? tags(join(src, dir)) : []
  return [
    { script: 'build', bin: './gradlew', args: [at.task, 'check'], dir: at.root },
    ...(go ? [{ script: 'test', bin: 'go', args: ['test', ...(t.length > 0 ? ['-tags', t.join(',')] : []), `./${relative(mod, dir)}/`], dir: mod }] : []),
  ]
}

/** On our own repos, ahead of each `go test` of `./...`, the wrapper installs every Gradle project under it whose folder holds Go tests. */
export function installed(src: string, list: Gate[]): Gate[] {
  return list.flatMap((gate) => {
    if (gate.bin !== 'go' || gate.args[0] !== 'test' || gate.args.at(-1) !== './...') return [gate]
    const projects = walk(join(src, gate.dir), (name) => name === 'build.gradle.kts').map((f) => dirname(f)).filter(tested)
    const builds = projects.flatMap((here): Gate[] => {
      const at = install(src, relative(src, here))
      return at === null ? [] : [{ script: 'build', bin: './gradlew', args: [at.task], dir: at.root, language: 'kotlin' }]
    })
    return [...builds, gate]
  })
}

/** On our own repos, the wrapper gates of each Gradle project a touched `.kt` or `.kts` sits in. */
export function gradles(src: string, touched: string[]): Gate[] {
  const dirs = new Set(touched.filter((f) => /\.kts?$/.test(f) && existsSync(join(src, f))).map((f) => home(src, f, (name) => name === 'build.gradle.kts')))
  return [...dirs].flatMap((dir) => (wrapped(src, dir) ?? []).map((g): Gate => ({ ...g, language: 'kotlin' })))
}

/** Our own repo's Go gates in each folder, the root included, whose `go.mod` is nearest a touched `.go`, then the `gradles` of each touched `.kt` or `.kts`. */
export function modules(src: string, touched: string[]): Gate[] {
  const dirs = new Set(touched.filter((f) => f.endsWith('.go') && existsSync(join(src, f)))
    .map((f) => home(src, f, (name) => name === 'go.mod')).filter((dir) => existsSync(join(src, dir, 'go.mod'))))
  return [...[...dirs].flatMap((dir) => RECIPES.go.raw.map((r): Gate => ({ ...r, dir, language: 'go' }))), ...gradles(src, touched)]
}

/** On our own repos, `go test -tags adapters ./...` at the `go.mod` folder of each touched `_test.go` behind that build tag. */
function tagged(src: string, touched: string[]): Gate[] {
  const dirs = new Set(touched.filter((f) => behind(join(src, f))).map((f) => home(src, f, (name) => name === 'go.mod')))
  return [...dirs].map((dir) => ({ script: 'test', bin: 'go', args: ['test', '-tags', 'adapters', './...'], dir, language: 'go' }))
}

/** On our own repos, the `modules` gates in any language but the plan's, whose own gates already ran, then the `tagged` Go tests. */
export function polyglot(src: string, outside: Outside, touched: string[]): Gate[] {
  if (outside.ours !== true) return []
  return [...modules(src, touched).filter((g) => g.language !== outside.language), ...tagged(src, touched)]
}
