import { homes, LANES } from '../cli/plan.ts'
import type { Lane } from '../store/lanes.ts'

/** The lane whose home `text` names first as a whole `owner/name`; on a shared home, the lane first in `LANES`. */
export function named(text: string): Lane | undefined {
  const at = (home: string) => new RegExp(`(?<![\\w.-])${home}(?![\\w-])`).exec(text)?.index ?? Infinity
  const found = LANES.map((lane) => ({ lane, at: Math.min(...homes(lane).map(at)) })).filter((l) => l.at < Infinity)
  return found.sort((a, b) => a.at - b.at)[0]?.lane
}
