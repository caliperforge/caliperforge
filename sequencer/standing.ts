import { section } from './brief.ts'

/** Only a hand-edited issue.md carries such a line: `carried` holds the brief writer's Standing to `STANDING`. */
export function granted(issue: string): string[] {
  const lines = section(issue, '## Standing').split('\n').filter((line) => /\bmay run only\b/.test(line))
  return [...new Set(lines.flatMap((line) => line.match(/`[^`]+`/g) ?? []))].map((span) => `Bash(${span.slice(1, -1)})`)
}
