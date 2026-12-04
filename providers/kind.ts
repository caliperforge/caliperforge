import type { McpSdkServerConfigWithInstance, TerminalReason } from '@anthropic-ai/claude-agent-sdk'
import type { Reading } from '../store/lanes.ts'

export interface Refusal {
  origin_kind: 'rail' | 'ruling' | 'incident'
  origin_ref: string
  path: string
}

/** `usd` is the run's cost ceiling; every price is dollars per million tokens, named like the `prices` columns. */
export interface CostWall { usd: number; input: number; cache_write: number; cache_write_1h: number; cache_read: number; output: number }

export interface Range { file: string; start: number; end: number }

export interface Miss { kind: 'read.map_miss' | 'read.slice_miss'; file: string; lines: string }

export interface Packet {
  prompt: string
  cwd: string
  transcript: string
  model: string
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  tools: string[]
  /** The seat or review this run fires, its `rules` id. A packet without one names no seat. */
  seat?: string
  /** The run's turn ceiling; a packet without one runs unbounded. */
  steps?: number
  /** What this one run may spend before it stops, cache reads left out. A packet without one is unwalled. */
  wall?: number
  /** What this one run may cost before it stops, every token priced, cache reads included. A packet without one is unpriced. */
  cost_wall?: CostWall
  /** The turns this run may take with nothing written. A packet without one gets `IDLE_TURNS`. */
  idle?: number
  /** Reads of `.sol` under `src/` or `lib/` must carry `offset` or `limit`. A packet without it reads whole files. */
  ranged?: boolean
  /** The map's ranges and this run's slice of them: a `.sol` read under `src/` or `lib/` outside either is logged, never denied. */
  map?: { ranges: Range[]; slice: Range[] }
  /** Bash runs under the SDK sandbox with no network. A packet without it keeps the network. */
  offline?: boolean
  refuse: (path: string) => Refusal | null
  /** Folders outside the checkout this run may read, never write. */
  reads?: string[]
  /** Variables this run's process gets on top of the credential's. */
  env?: Record<string, string>
  servers?: Record<string, McpSdkServerConfigWithInstance>
}

/** The SDK moves a Bash run past its 600s default to the background, where the seat never sees its output. */
export const FOREGROUND = { BASH_DEFAULT_TIMEOUT_MS: '1800000', BASH_MAX_TIMEOUT_MS: '1800000', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' }

/** `stop_reason` is the SDK's `terminal_reason` verbatim, so the refire keys on the SDK's own spelling. */
export const CAPPED: Extract<TerminalReason, 'max_turns'> = 'max_turns'
export const API_ERROR = 'api_error'

/** `Bash(gradle:*)` is still Bash: a tool's permission pattern does not change which tool it is. */
export function bare(tool: string): string {
  return tool.split('(')[0] ?? tool
}

/** The `Bash(<pattern>)` entries of a tool list. A seat that names none may run no command. */
const RULE = /^Bash\((.+)\)$/

/** Chaining, substitution and redirection reach a second command the pattern never admitted. */
const CHAINED = /[;&|`$<>\n()]/

export function admitted(tools: string[], command: string): boolean {
  const patterns = tools.flatMap((tool) => RULE.exec(tool)?.[1] ?? [])
  return !CHAINED.test(command) && patterns.some((pattern) => admits(pattern, command))
}

function admits(pattern: string, command: string): boolean {
  if (!pattern.endsWith(':*')) return command === pattern
  const prefix = pattern.slice(0, -2)
  return command === prefix || command.startsWith(`${prefix} `)
}

type Ended = 'completed' | 'stopped'

export interface Fired {
  text: string
  transcript_path: string
  usage: { input: number; cache: number; write?: number; write_1h?: number; output: number; cost?: number }
  seconds: number
  ended: Ended
  exit: number
  stop_reason: string | null
  denials: number
  session?: string
  /** The subscription windows the provider reported during the run: what the usage band steps the lanes by. */
  limits?: Reading[]
  /** Each Bash command whose network attempt the sandbox refused, on an offline packet that saw one. */
  offline?: string[]
  /** Each read that fell outside the map or the slice, on a mapped packet that saw one. */
  misses?: Miss[]
}

export interface Provider {
  name: 'claude-agent-sdk' | 'anthropic-api' | 'deepseek'
  fire: (packet: Packet) => Promise<Fired>
}
