import { isAbsolute, resolve } from 'node:path'
import { within } from './looked.ts'
import { real } from './read.ts'

/** The only builds and runs a seat holding `Bash($TMPDIR:*)` is allowed outright: a build in a checkout folder, a `./cmd` run, and a binary named by its absolute path. */
const BUILD = /^go -C (\S+) build(?: |$)/
const RUN = /^go run \.\/cmd\/[\w-]+(?: |$)/
const WORD = /^[\w./=:,+-]+$/
const ABSOLUTE = /(?:^|=)(\/.*)$/

/** Whether every path a build, run or binary names keeps to the checkout and `tmp`, `undefined` when the command is none of them. */
export function scratched(cwd: string, tmp: string | undefined, command: string): boolean | undefined {
  const dir = BUILD.exec(command)?.[1]
  if (dir === undefined && !RUN.test(command) && !command.startsWith('/')) return undefined
  const words = command.split(' ')
  if (tmp === undefined || words.some((word) => !WORD.test(word) || word.includes('..'))) return false
  if (dir !== undefined && (isAbsolute(dir) || !within(real(resolve(cwd)), real(resolve(cwd, dir))))) return false
  return words.flatMap((word) => ABSOLUTE.exec(word)?.[1] ?? []).every((path) => within(real(resolve(tmp)), real(path)))
}
