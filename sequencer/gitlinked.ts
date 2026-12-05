import { files, type Refused } from './brief.ts'

export const GITLINK = /\bgit submodule (?:add https:\/\/github\.com\/[\w-]+\/[\w.-]+|update --init) ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)/g

const NAMED = /\bsubmodule at `?(?![\da-f]{7,40}(?![\w/-]))([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)/gi

/** The seat.tools gate runs `git submodule add` and its pin only for a path the fence holds beside `.gitmodules`. */
export function gitlinked(brief: string, ask: string): Refused | null {
  const listed = new Set(files(brief).map((f) => f.path))
  for (const m of [...ask.matchAll(GITLINK), ...ask.matchAll(NAMED)]) {
    const path = (m[1] ?? '').replace(/\.+$/, '')
    const missing = ['.gitmodules', path].find((p) => !listed.has(p))
    if (missing !== undefined) return { span: missing, reason: `${path} is the submodule the ask adds; give it and .gitmodules each their own Files row` }
  }
  return null
}
