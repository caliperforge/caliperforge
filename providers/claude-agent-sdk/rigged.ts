import type { Packet } from '../kind.ts'

/** The only git a seat holding `Bash(git worktree add:*)` runs: a worktree at a relative path pinned to a sha. */
const WORKTREE = /^git worktree add ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) [0-9a-f]{7,40}$/
/** Its recursive submodule init, at the checkout root or at a relative path. */
const RECURSIVE = /^git (?:-C ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) )?submodule update --init --recursive$/

/** Both write the checkout's git dir, so only a fence holding the whole checkout, the fuzz-rig clone, admits them. */
export function rigged(packet: Packet, command: string): boolean {
  const match = WORKTREE.exec(command) ?? RECURSIVE.exec(command)
  return match !== null && packet.refuse('.') === null && packet.refuse(match[1] ?? '.') === null
}
