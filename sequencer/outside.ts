import { section } from './brief.ts'

/** A row a builder owns a path outside the list with: `- <path> — <why>`, a `<path>` ending in `/` owning the folder. */
const OWNED = /^\s*[-*]\s*`?([A-Za-z0-9_./-]+(?:\.[A-Za-z0-9]+|\/))`?\s+(?:—|–|--?)\s+\S/

export const outsideRows = (text: string): string[] =>
  section(text, '## Outside the files').split('\n').flatMap((l) => OWNED.exec(l)?.[1] ?? [])

export const owns = (rows: string[], path: string): boolean =>
  rows.some((r) => (r.endsWith('/') ? path.startsWith(r) : r === path))
