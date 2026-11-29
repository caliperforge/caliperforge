import { files, type Refused } from './brief.ts'

export const GITLINK = /\bgit submodule add https:\/\/github\.com\/[\w-]+\/[\w.-]+ ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)/g

/** The seat.tools gate runs `git submodule add` and its pin only for a path the fence holds beside `.gitmodules`. */
export function gitlinked(brief: string, ask: string): Refused | null {
  const listed = new Set(files(brief).map((f) => f.path))
  for (const m of ask.matchAll(GITLINK)) {
    const path = (m[1] ?? '').replace(/\.+$/, '')
    const missing = ['.gitmodules', path].find((p) => !listed.has(p))
    if (missing !== undefined) return { span: missing, reason: `${path} is the submodule the ask adds; list it and .gitmodules under ## Files, each on its own row` }
  }
  return null
}
