import type { Packet } from '../kind.ts'
import { gitlink } from './gitlink.ts'

/** The only git a seat holding `Bash(git submodule add:*)` runs: a github https submodule at a relative path, its init, its url, its fetch of one sha, and its pin. */
const SUBMODULE = /^git submodule add https:\/\/github\.com\/[\w-]+\/[\w.-]+ ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/
const INIT = /^git submodule update --init ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/
const SET_URL = /^git submodule set-url ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) https:\/\/github\.com\/[\w-]+\/[\w.-]+$/
const FETCHED = /^git -C ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) fetch (?:--depth [1-9]\d* )?https:\/\/github\.com\/[\w-]+\/[\w.-]+ [0-9a-f]{40}$/
const PINNED = /^git -C ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) checkout [0-9a-f]{7,40}$/

/** Each shape, the verb its refusal names, and whether it writes `.gitmodules`. */
const SHAPES: [RegExp, string, boolean][] = [
  [SUBMODULE, 'git submodule add', true],
  [INIT, 'git submodule update --init', false],
  [SET_URL, 'git submodule set-url', true],
  [FETCHED, 'git fetch', false],
  [PINNED, 'git checkout', false],
]

/** Why a submodule add, init, set-url, fetch or pin is refused, `null` when its paths are listed, `undefined` when the command is none of them. */
export function unlisted(packet: Packet, rest: string): string | null | undefined {
  for (const [shape, verb, writes] of SHAPES) {
    const dir = shape.exec(rest)?.[1]
    if (dir === undefined) continue
    const unlinked = packet.refuse('.gitmodules') !== null && (writes || !gitlink(packet.cwd, dir))
    const missing = unlinked ? '.gitmodules' : packet.refuse(dir) === null ? null : dir
    if (missing === null) return null
    return `ruling:seat.tools refuses ${verb} for ${dir}: ${missing} is not on this job's files list (cf files <plan> add ${missing})`
  }
  return undefined
}
