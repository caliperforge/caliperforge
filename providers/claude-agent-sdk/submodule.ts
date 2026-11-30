import type { Packet } from '../kind.ts'
import { gitlink } from './gitlink.ts'

/** The only git a seat holding `Bash(git submodule add:*)` runs: a github https submodule at a relative path, its init, and its pin. */
const SUBMODULE = /^git submodule add https:\/\/github\.com\/[\w-]+\/[\w.-]+ ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/
const INIT = /^git submodule update --init ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/
const PINNED = /^git -C ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) checkout [0-9a-f]{7,40}$/

/** Why a submodule add, init or pin is refused, `null` when its paths are listed, `undefined` when the command is none of them. */
export function unlisted(packet: Packet, rest: string): string | null | undefined {
  const added = SUBMODULE.exec(rest)
  const inited = INIT.exec(rest)
  const dir = (added ?? inited ?? PINNED.exec(rest))?.[1]
  if (dir === undefined) return undefined
  const unlinked = packet.refuse('.gitmodules') !== null && (added !== null || !gitlink(packet.cwd, dir))
  const missing = unlinked ? '.gitmodules' : packet.refuse(dir) === null ? null : dir
  if (missing === null) return null
  const verb = added !== null ? 'git submodule add' : inited !== null ? 'git submodule update --init' : 'git checkout'
  return `ruling:seat.tools refuses ${verb} for ${dir}: ${missing} is not on this job's files list (cf files <plan> add ${missing})`
}
