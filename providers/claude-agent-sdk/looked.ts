import { homedir } from 'node:os'
import { isAbsolute, relative, resolve } from 'node:path'
import { admitted } from '../kind.ts'
import { real } from './read.ts'

const LOOKS = ['Bash(cat:*)', 'Bash(head:*)', 'Bash(tail:*)', 'Bash(grep:*)', 'Bash(wc:*)', 'Bash(ls:*)']

/** Flags that follow a file forever or read a pattern or file list from a path the check never sees. */
const UNLOOKED = /^(?:-[^-]*[efF]|--(?:f|regexp))/

export function looked(cwd: string, reads: string[], command: string): boolean {
  if (!admitted(LOOKS, command)) return false
  const [name, ...words] = command.replace(/['"\\]/g, '').split(/\s+/)
  if (words.some((word) => UNLOOKED.test(word))) return false
  const args = words.filter((word) => !word.startsWith('-') && !/^\+?\d+$/.test(word))
  const paths = (name === 'grep' ? args.slice(1) : args).map((word) => word.replace(/^~/, homedir()))
  return paths.length > 0 && !paths.some((path) => /[{*?[]/.test(path))
    && paths.every((path) => reads.some((dir) => within(real(resolve(dir)), real(resolve(cwd, path)))))
}

export function within(dir: string, target: string): boolean {
  const rel = relative(dir, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
