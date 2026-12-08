import { homedir } from 'node:os'

/** The paths a `cat` names with the shell's quotes removed, or null when a word holds a brace or glob the shell expands past it. */
export function catted(command: string): string[] | null {
  if (!/^cat(?:\s|$)/.test(command)) return []
  const words = command.replace(/['"\\]/g, '').split(/\s+/).slice(1).map((word) => word.replace(/^~/, homedir()))
  return words.some((word) => /[{*?[]/.test(word)) ? null : words
}
