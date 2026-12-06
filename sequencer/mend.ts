import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { escape } from '../cli/cites.ts'
import { files, section, STANDING } from './brief.ts'
import { fenced, ruled } from './verbatim.ts'

/** The reply with each fault fixed whose fix its refusal spells out. */
export function mended(brief: string, ask: string, src: string): string {
  const fixes = [standing, (b: string) => unmarked(b, src), (b: string) => appended(b, '## Approach', fenced(ask).filter((block) => !b.includes(block))), (b: string) => rulings(b, ask)]
  return fixes.reduce((b, fix) => fix(b), brief)
}

function standing(brief: string): string {
  const lines = brief.split('\n')
  const from = lines.findIndex((l) => l.trimEnd() === '## Standing')
  if (from === -1) return brief
  const end = lines.findIndex((l, i) => i > from && (l.trim().startsWith('```') || l.trim() === '---' || l.startsWith('## ')))
  const to = end === -1 ? lines.length : end
  if (lines.slice(from + 1, to).map((l) => l.trim()).filter((l) => l !== '').join('\n') === STANDING.join('\n')) return brief
  return [...lines.slice(0, from + 1), '', ...STANDING, '', ...lines.slice(to)].join('\n')
}

function unmarked(brief: string, src: string): string {
  const linked = files(brief, false).some((f) => f.path === '.gitmodules')
  const held = new Set(files(brief, linked).filter((f) => f.is_new && existsSync(join(src, f.path))).map((f) => f.path))
  const rows = section(brief, '## Files')
  const fixed = rows.split('\n').map((line) => files(`## Files\n${line}`, linked).filter((f) => f.is_new && held.has(f.path))
    .reduce((row, { path }) => row.replace(new RegExp(`(^|[\\s\`])(${escape(path)}(?::[\\d,-]+)?\`?)\\s*\\(new\\)`), '$1$2'), line)).join('\n')
  return fixed === rows ? brief : brief.replace(`## Files\n${rows}`, () => `## Files\n${fixed}`)
}

function rulings(brief: string, ask: string): string {
  const missing = ruled(ask).filter((block) => !section(brief, '## Rulings').includes(block))
  if (missing.length === 0 || /^## Rulings[ \t]*$/m.test(brief)) return appended(brief, '## Rulings', missing)
  return appended(brief.replace(/^## Settled facts[ \t]*$/m, '## Rulings\n\n$&'), '## Rulings', missing)
}

/** The brief with `blocks` at the end of the section under `heading`, before the next heading. */
function appended(brief: string, heading: string, blocks: string[]): string {
  const lines = brief.split('\n')
  const from = lines.findIndex((l) => l.trimEnd() === heading)
  if (from === -1 || blocks.length === 0) return brief
  const next = lines.findIndex((l, i) => i > from && l.startsWith('## '))
  const to = next === -1 ? lines.length : next
  const end = lines.slice(0, to).findLastIndex((l, i) => i <= from || l.trim() !== '') + 1
  return [...lines.slice(0, end), ...blocks.flatMap((block) => ['', block]), '', ...lines.slice(to)].join('\n')
}
