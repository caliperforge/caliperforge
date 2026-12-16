import { admitted } from '../kind.ts'

/** A `Bash(<prefix>/:*)` row, whose prefix ends mid-word where `admits` needs a space. */
export const FOLDER = /^Bash\((.+\/):\*\)$/


export function foldered(tools: string[], command: string): boolean {
  if (!tools.flatMap((tool) => FOLDER.exec(tool)?.[1] ?? []).some((prefix) => command.startsWith(prefix))) return false
  const words = command.replace(/['"\\]/g, '').split(/\s+/).flatMap((word) => [word, word.slice(word.indexOf('=') + 1)])
  return admitted([`Bash(${command})`], command) && words.every((word) => !/^[/~]/.test(word) && !word.split('/').includes('..'))
}
