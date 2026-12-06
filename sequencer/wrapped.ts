import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Gate } from './gates.ts'
import { home } from './recipes.ts'

const rooted = (here: string): boolean => existsSync(join(here, 'settings.gradle.kts')) && existsSync(join(here, 'gradlew'))

/** A Kotlin project under a Gradle root above it: the root's wrapper builds and checks it, then `go test` runs the folder's Go tests. */
export function wrapped(src: string, dir: string): Gate[] | null {
  if (dir === '') return null
  const root = home(src, dir, (name, here) => name === 'gradlew' && rooted(here))
  if (!rooted(join(src, root))) return null
  const mod = home(src, join(dir, 'go.mod'), (name) => name === 'go.mod')
  const go = readdirSync(join(src, dir)).some((n) => n.endsWith('_test.go')) && existsSync(join(src, mod, 'go.mod'))
  return [
    { script: 'build', bin: './gradlew', args: [`:${relative(root, dir).split('/').join(':')}:installDist`, 'check'], dir: root },
    ...(go ? [{ script: 'test', bin: 'go', args: ['test', `./${relative(mod, dir)}/`], dir: mod }] : []),
  ]
}

/** On our own repos, the wrapper gates of each Gradle project a touched `.kt` or `.kts` sits in. */
export function gradles(src: string, touched: string[]): Gate[] {
  const dirs = new Set(touched.filter((f) => /\.kts?$/.test(f) && existsSync(join(src, f))).map((f) => home(src, f, (name) => name === 'build.gradle.kts')))
  return [...dirs].flatMap((dir) => (wrapped(src, dir) ?? []).map((g): Gate => ({ ...g, language: 'kotlin' })))
}
