import type { Packet } from '../kind.ts'

/** The only git a seat holding `Bash(git worktree add:*)` runs: a worktree at a relative path pinned to a sha. */
const WORKTREE = /^git worktree add ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) [0-9a-f]{7,40}$/
/** Its recursive submodule init, at the checkout root or at a relative path. */
const RECURSIVE = /^git (?:-C ([\w-][\w.-]*(?:\/[\w-][\w.-]*)*) )?submodule update --init --recursive$/

export function rigged(packet: Packet, command: string): boolean {
  const match = WORKTREE.exec(command) ?? RECURSIVE.exec(command)
  return match !== null && packet.refuse(match[1] ?? '.') === null
}
