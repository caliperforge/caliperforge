import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { type Failure, type Run, tail } from './checks.ts'
import type { Gate } from './gates.ts'

export function bare(src: string): boolean {
  return existsSync(join(src, 'package-lock.json')) && !existsSync(join(src, 'node_modules'))
}

/** Our own Go and Gradle tests reach the repo's node tools, so a bare checkout runs `npm ci` before them. */
export function primed(src: string, list: Gate[], run: Run): Failure | null {
  const ci = bare(src) && list.some((g) => g.bin === 'go' || g.bin === './gradlew') ? run(['ci'], src) : null
  return ci?.ok === false ? { script: 'ci', command: 'npm ci', code: ci.code, output: tail(ci.output), tests: [], retried: false } : null
}
