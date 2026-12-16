import { admitted } from '../kind.ts'

/** A `Bash(<prefix>/:*)` row, whose prefix ends mid-word where `admits` needs a space. */
const FOLDER = /^Bash\((.+\/):\*\)$/

/** Whether a command under a folder row stays unchained and names only paths inside the checkout; undefined when no such row starts it. */
export function foldered(tools: string[], command: string): boolean | undefined {
  if (!tools.flatMap((tool) => FOLDER.exec(tool)?.[1] ?? []).some((prefix) => command.startsWith(prefix))) return undefined
  const words = command.replace(/['"\\]/g, '').split(/\s+/).flatMap((word) => [word, word.slice(word.indexOf('=') + 1)])
  return admitted([`Bash(${command})`], command) && words.every((word) => !/^[/~]/.test(word) && !word.split('/').includes('..'))
}
