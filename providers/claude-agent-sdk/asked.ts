import type { Options } from '@anthropic-ai/claude-agent-sdk'
import type { Packet } from '../kind.ts'

export const WRITES = new Set(['Write', 'Edit', 'NotebookEdit'])

/** The CLI's sensitive-file safety check asks here even after the hook allowed the write. */
export function asked(packet: Packet): NonNullable<Options['canUseTool']> {
  return (tool, input) => {
    const refused = wroteOutside(packet, tool, input)
    if (refused === null && WRITES.has(tool) && typeof input.file_path === 'string') return Promise.resolve({ behavior: 'allow', updatedInput: input })
    return Promise.resolve({ behavior: 'deny', message: refused ?? `ruling:seat.tools refuses ${tool}` })
  }
}

export function wroteOutside(packet: Packet, tool: string, args: unknown): string | null {
  if (!WRITES.has(tool)) return null
  const path = (args as { file_path?: unknown }).file_path
  if (typeof path !== 'string') return null
  const refusal = packet.refuse(path)
  return refusal === null ? null : `${refusal.origin_kind}:${refusal.origin_ref} refuses a write to ${refusal.path}`
}
