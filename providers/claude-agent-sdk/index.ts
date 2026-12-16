import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { query, type HookInput, type SDKMessage, type SDKRateLimitInfo, type SDKResultMessage, type SyncHookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import type { Reading } from '../../store/lanes.ts'
import { credential } from '../credential.ts'
import { admitted, bare, type CostWall, type Fired, type Miss, type Packet, type Provider } from '../kind.ts'
import { allow } from './allow.ts'
import { asked, WRITES, wroteOutside } from './asked.ts'
import { catted } from './cat.ts'
import { foldered } from './folder.ts'
import { ghWrite } from './gh.ts'
import { within } from './looked.ts'
import { cut, sealed } from './offline.ts'
import { judged, real } from './read.ts'
import { rigged } from './rigged.ts'
import { scratched } from './scratch.ts'
import { unlisted } from './submodule.ts'

const READS = new Set(['Read', 'Glob', 'Grep'])

/** A builder that has taken this many model turns and written nothing is reading, not building. */
export const IDLE_TURNS = 20

/** A run stops at its `FENCED`th write outside the fence; every one before it is denied and the seat goes on. */
export const FENCED = 5

/** A run that reads one file more than this many times is looping on it, not reading it. */
export const REPEAT_READS = 60

export const claudeAgentSdk: Provider = { name: 'claude-agent-sdk', fire }

async function fire(packet: Packet): Promise<Fired> {
  const started = Date.now()
  const refused: string[] = []
  const limits: Reading[] = []
  const spent = new Map<string, number>()
  const cost = new Map<string, number>()
  const pace = { turns: new Set<string>(), wrote: false, fenced: 0, reads: new Map<string, number>(), misses: [] as Miss[] }
  const offline: string[] = []
  const transcript = openTranscript(packet)
  const run = query({
    prompt: `${packet.prompt}\n\n# Working folder\n\n${packet.cwd}`,
    options: {
      cwd: packet.cwd,
      env: { ...credential().env, ...packet.env },
      model: packet.model,
      effort: packet.effort,
      tools: offered(packet.tools),
      allowedTools: packet.tools,
      ...(packet.steps === undefined ? {} : { maxTurns: packet.steps }), ...(packet.servers === undefined ? {} : { mcpServers: packet.servers }),
      settingSources: [], systemPrompt: { type: 'preset', preset: 'claude_code', excludeDynamicSections: true },
      permissionMode: 'default', ...(packet.offline === true ? sealed(packet.env?.TMPDIR) : { canUseTool: asked(packet) }),
      hooks: { ...(packet.offline === true ? cut(offline) : {}), PreToolUse: [{ hooks: [(input) => {
        count(pace, packet, input)
        const over = walled(packet.wall, total(spent)) ?? costWalled(packet.cost_wall, total(cost))
          ?? idle(packet.tools, pace.wrote, pace.turns.size, packet.idle) ?? repeated(packet.tools, pace.reads)
        const decision = over === null ? gate(packet, input, pace.fenced) : stop(over)
        if (over === null && writing(input)) tally(pace, decision)
        if (decision.stopReason !== undefined) refused.push(decision.stopReason)
        return Promise.resolve(decision)
      }] }] },
    },
  })
  for await (const message of run) {
    transcript(message)
    if (message.type === 'assistant') charge(message, pace.turns, { spent, cost }, packet.cost_wall)
    if (message.type === 'rate_limit_event') limits.push(...readings(message.rate_limit_info, new Date().toISOString()))
    if (message.type === 'result') return { ...fired(message, started, refused), limits, transcript_path: packet.transcript, ...(offline.length === 0 ? {} : { offline }), ...(pace.misses.length === 0 ? {} : { misses: pace.misses }) }
  }
  throw new Error('claude-agent-sdk closed without a result message')
}

/**
 * The wall is read before the tool call that would feed another turn to the model, never after the
 * bill. A runaway run is tool-driven, so this is the seam every extra turn passes through; a run that spends
 * its wall inside one turn still stops at the next one, which is the earliest any brake can act.
 */
export function walled(wall: number | undefined, spent: number): string | null {
  if (wall === undefined || spent < wall) return null
  return `ruling:run.token_wall stopped the run at ${million(spent)} tokens, past the ${million(wall)} wall`
}

export function costWalled(wall: CostWall | undefined, usd: number): string | null {
  if (wall === undefined || usd < wall.usd) return null
  return `ruling:run.cost_wall stopped the run at $${usd.toFixed(2)}, past the $${String(wall.usd)} wall`
}

/** A builder that has spent `limit` turns without one write stops, before the wall would catch it. Seats without Write never trip. */
export function idle(tools: string[], wrote: boolean, turns: number, limit = IDLE_TURNS): string | null {
  if (wrote || turns < limit || !tools.some((t) => WRITES.has(bare(t)))) return null
  return `ruling:run.idle stopped the run after ${String(turns)} turns with nothing written`
}

export function repeated(tools: string[], reads: Map<string, number>, limit = REPEAT_READS): string | null {
  if (!tools.some((t) => bare(t) === 'Read')) return null
  for (const [path, n] of reads) if (n > limit) return `ruling:run.repeat_read stopped the run after ${String(n)} reads of ${path}`
  return null
}

function count(pace: { reads: Map<string, number>; misses: Miss[] }, packet: Packet, input: HookInput): void {
  if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Read') return
  const path = (input.tool_input as { file_path?: unknown }).file_path
  if (typeof path === 'string') pace.reads.set(path, (pace.reads.get(path) ?? 0) + 1)
  const miss = packet.map === undefined ? null : judged(packet.map, packet.cwd, input.tool_name, input.tool_input)
  if (miss !== null) pace.misses.push(miss)
}

function writing(input: HookInput): boolean {
  return input.hook_event_name === 'PreToolUse' && WRITES.has(input.tool_name)
}

function tally(pace: { wrote: boolean; fenced: number }, decision: SyncHookJSONOutput): void {
  if (decision.hookSpecificOutput === undefined) pace.wrote = true
  else pace.fenced += 1
}

/**
 * What a turn adds against the wall; cache reads are recorded, capped only by the cost wall. The SDK sends one assistant message
 * per content block, each carrying the whole turn's usage under the same message id, so one turn is one id,
 * counted once, at its largest.
 */
function total(spent: Map<string, number>): number {
  let sum = 0
  for (const tokens of spent.values()) sum += tokens
  return sum
}

function charge(message: SDKMessage & { type: 'assistant' }, turns: Set<string>, meters: Record<'spent' | 'cost', Map<string, number>>, wall: CostWall | undefined): void {
  const id = (message.message as { id?: string }).id ?? `turn-${String(turns.size)}`
  turns.add(id)
  meters.spent.set(id, Math.max(meters.spent.get(id) ?? 0, turn(message)))
  if (wall !== undefined) meters.cost.set(id, Math.max(meters.cost.get(id) ?? 0, priced(message, wall)))
}

function turn(message: SDKMessage & { type: 'assistant' }): number {
  const used = message.message.usage
  return used.input_tokens + (used.cache_creation_input_tokens ?? 0) + used.output_tokens
}

export function priced(message: SDKMessage & { type: 'assistant' }, wall: CostWall): number {
  const used = message.message.usage
  const hour = used.cache_creation?.ephemeral_1h_input_tokens ?? 0
  const written = (used.cache_creation_input_tokens ?? 0) - hour
  return (used.input_tokens * wall.input + written * wall.cache_write + hour * wall.cache_write_1h
    + (used.cache_read_input_tokens ?? 0) * wall.cache_read + used.output_tokens * wall.output) / 1e6
}

function million(n: number): string {
  return `${(n / 1e6).toFixed(1)}M`
}

const WINDOWS = ['five_hour', 'seven_day'] as const

type Unified = Partial<Record<string, { utilization?: number; resetsAt?: number }>>

/**
 * The windows one rate-limit event reports. The event names one window and its status; the CLI also
 * sends `unifiedWindows` with both, and a window other than the named one is `allowed` until it is full.
 */
export function readings(info: SDKRateLimitInfo, at: string): Reading[] {
  const unified = (info as { unifiedWindows?: Unified }).unifiedWindows ?? {}
  return WINDOWS.flatMap((kind): Reading[] => {
    const own = info.rateLimitType === kind
    const utilization = (own ? info.utilization : undefined) ?? unified[kind]?.utilization
    const resets = (own ? info.resetsAt : undefined) ?? unified[kind]?.resetsAt
    if (utilization === undefined || resets === undefined) return []
    const status = own ? info.status : utilization >= 1 ? 'rejected' : 'allowed'
    return [{ observed_at: at, rate_limit_type: kind, resets_at: resets, status, utilization }]
  })
}

/**
 * What the session is offered, as against `allowedTools`, which only auto-approves.
 * A seat that never names `Bash(…)` never sees Bash, so it cannot open on a command the gate must refuse.
 */
export function offered(tools: string[]): string[] {
  return [...new Set(tools.map(bare))]
}

/** The stream as it arrived, one JSON message per line, before any reading of it. */
function openTranscript(packet: Packet): (message: unknown) => void {
  mkdirSync(dirname(packet.transcript), { recursive: true })
  writeFileSync(packet.transcript, '')
  return (message) => { appendFileSync(packet.transcript, `${JSON.stringify(message)}\n`) }
}

/** A write outside the fence is denied and the seat goes on, until the `FENCED`th in a run stops it. A command outside the seat's list is refused and the seat goes on with its other tools. */
export function gate(packet: Packet, input: HookInput, fenced = 0): SyncHookJSONOutput {
  if (input.hook_event_name !== 'PreToolUse') return { continue: true }
  if ((input.tool_input as { run_in_background?: unknown }).run_in_background === true) return deny('ruling:seat.tools refuses run_in_background: run it in the foreground and wait for it')
  if (input.tool_name === 'Bash') return ran(packet, input.tool_input)
  const away = readOutside(packet.cwd, input.tool_name, input.tool_input, packet.reads)
  if (away !== null) return deny(away)
  const whole = wholeRead(packet, input.tool_name, input.tool_input)
  if (whole !== null) return deny(whole)
  const denied = wroteOutside(packet, input.tool_name, input.tool_input)
  const path = (input.tool_input as { file_path?: unknown }).file_path
  if (denied === null) return WRITES.has(input.tool_name) && typeof path === 'string' && basename(path) === '.gitmodules' ? allow() : { continue: true }
  return fenced + 1 < FENCED ? deny(denied) : stop(denied)
}

/** A read outside the checkout is refused and the seat goes on: what it needs from a dependency is in the brief's Settled facts. */
export function readOutside(cwd: string, tool: string, args: unknown, reads: string[] = []): string | null {
  if (!READS.has(tool)) return null
  const given = args as { file_path?: unknown; path?: unknown }
  const path = typeof given.file_path === 'string' ? given.file_path : typeof given.path === 'string' ? given.path : null
  if (path === null) return null
  const target = real(resolve(cwd, path))
  if (SPILLED.test(target) || TASKS.test(target)) return null
  const rel = relative(real(resolve(cwd)), target)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return null
  if (reads.some((dir) => within(real(resolve(dir)), target))) return null
  return `ruling:run.outside_checkout refuses a read of ${path}: read nothing outside the checkout; the brief's Settled facts hold what the change needs from outside it`
}

function wholeRead(packet: Packet, tool: string, args: unknown): string | null {
  const given = args as { file_path?: unknown; offset?: unknown; limit?: unknown }
  if (packet.ranged !== true || packet.map !== undefined || tool !== 'Read' || typeof given.file_path !== 'string') return null
  if (given.offset !== undefined || given.limit !== undefined) return null
  const rel = relative(real(resolve(packet.cwd)), real(resolve(packet.cwd, given.file_path)))
  if (!/^(?:src|lib)\/.*\.sol$/.test(rel)) return null
  return `ruling:run.whole_read refuses a whole read of ${given.file_path}: read the line ranges the handoff's ## Reads names, with offset and limit`
}

/** Where the harness spills a tool result too long to hand back inline; the seat reads its own output there. */
const SPILLED = /\/\.claude\/projects\/[^/]+\/[^/]+\/tool-results\//

/** Where the harness writes a backgrounded command's output, under `/tmp` or macOS's `/private/tmp`. */
const TASKS = /\/tmp\/claude[^/]*\/[^/]+\/tasks\/[^/]+\.output$/

function ran(listed: Packet, args: unknown): SyncHookJSONOutput {
  const timed = listed.tools.includes('Bash(time:*)')
  const packet = timed ? { ...listed, tools: listed.tools.filter((t) => t !== 'Bash(time:*)') } : listed
  const given = args as { command?: unknown }
  const said = given.command
  const command = typeof said === 'string' ? said.trim() : ''
  const moved = unmoved(packet.cwd, command)
  const rest = timed ? moved.replace(/^time /, '') : moved
  if (packet.tools.includes('Bash(gh workflow run:*)') && (DISPATCH.test(rest) || BOARD.test(rest))) return { continue: true }
  if (ghWrite(rest)) return deny(`ruling:seat.tools refuses ${JSON.stringify(command)}: gh runs only as a gh api GET read`)
  const refused = deny(`ruling:seat.tools refuses the command ${JSON.stringify(command)}`)
  if (packet.tools.includes('Bash($TMPDIR:*)')) {
    const run = scratched(packet.cwd, packet.env?.TMPDIR, rest)
    if (run !== undefined) return run ? allow() : refused
  }
  if (packet.tools.includes('Bash(git submodule add:*)') && /^git(?:\s|$)/.test(rest)) {
    const reason = unlisted(packet, rest)
    if (reason !== undefined) return reason === null ? allow() : deny(reason)
    if (/^git submodule(?:\s|$)/.test(rest)) return refused
  }
  if (packet.tools.includes('Bash(git clone:*)') && /^git(?:\s|$)/.test(rest)) {
    const dir = (CLONE.exec(rest) ?? MEASURED.exec(rest))?.[1]
    return dir !== undefined && packet.refuse(`.cf/measure/${dir}`) === null ? { continue: true } : refused
  }
  if (packet.tools.includes('Bash(git worktree add:*)') && /^git(?:\s|$)/.test(rest)) return rigged(packet, rest) ? allow() : refused
  const run = foldered(packet.tools, rest)
  if (run !== undefined) return run ? allow() : refused
  if (!admitted(packet.tools, rest) || OUTPUT.test(rest.replace(/['"\\]/g, '')) || (/^aws(?:\s|$)/.test(rest) && !UNSIGNED.test(rest))) return refused
  const paths = catted(rest)
  const away = paths?.map((path) => readOutside(packet.cwd, 'Read', { file_path: path }, packet.reads)).find((reason) => reason !== null)
  return paths === null ? refused : away === undefined ? { continue: true } : deny(away)
}

/** `cd <cwd> && ` moves nowhere, so what follows it is judged alone; a folder bash would expand is never stripped. */
const CD = /^cd\s+(?:"([\w./ -]+)"|([\w./-]+))\s+&&\s+/

/** The only git a seat holding `Bash(git clone:*)` runs: a github https clone under `.cf/measure/`, and its pin. */
const CLONE = /^git clone https:\/\/github\.com\/[\w-]+\/[\w.-]+ \.cf\/measure\/([\w-][\w.-]*)$/
const MEASURED = /^git -C \.cf\/measure\/([\w-][\w.-]*) checkout [0-9a-f]{7,40}$/

/** The only gh a seat holding `Bash(gh workflow run:*)` runs: one workflow on main of one of our repos, or fuzz-rig's board with its `generator` and an optional `repeats`. */
const DISPATCH = /^gh workflow run \w[\w-]*(?:\.ya?ml)? --repo caliperforge\/[\w.-]+ --ref main$/
const BOARD = /^gh workflow run board\.yml --repo caliperforge\/fuzz-rig --ref main -f generator=(?:ours|ours-blind|solana-fuzz|stub)(?: -f repeats=[1-9]\d*)?$/

/** The one `git log` option that writes a file, git-log(1) `--output=<file>`, read with the shell's quotes removed. */
const OUTPUT = /^git log\s(?:.*\s)?--output(?:=|\s|$)/

/** The only aws a seat holding `Bash(aws s3:*)` runs: an unsigned s3 read. */
const UNSIGNED = /^aws s3 (?:ls|cp|sync)(?: \S+)* --no-sign-request(?: \S+)*$/

function unmoved(cwd: string, command: string): string {
  const cd = CD.exec(command)
  if (cd === null) return command
  const dir = cd[1] ?? cd[2] ?? ''
  return real(resolve(cwd, dir)) === real(resolve(cwd)) ? command.slice(cd[0].length) : command
}

function deny(reason: string): SyncHookJSONOutput {
  return { continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
}

function stop(reason: string): SyncHookJSONOutput {
  return {
    continue: false,
    stopReason: reason,
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }
}

export function fired(message: SDKResultMessage, started: number, refused: string[]): Omit<Fired, 'transcript_path'> {
  const usage = Object.values(message.modelUsage).reduce(
    (n, u) => ({
      input: n.input + u.inputTokens + u.cacheCreationInputTokens,
      cache: n.cache + u.cacheReadInputTokens,
      write: n.write + u.cacheCreationInputTokens,
      output: n.output + u.outputTokens,
    }),
    { input: 0, cache: 0, write: 0, output: 0 },
  )
  const denials = refused.length + message.permission_denials.length
  const ended = message.terminal_reason ?? (refused.length > 0 ? 'hook_stopped' : 'completed')
  const text = message.subtype === 'success' ? message.result : message.errors.join('\n')
  const stopped = message.is_error || ended !== 'completed'
  return {
    text: text === '' ? refused.join('\n') : text,
    usage: { ...usage, write_1h: message.usage.cache_creation.ephemeral_1h_input_tokens, cost: message.total_cost_usd },
    seconds: (Date.now() - started) / 1000,
    ended: stopped ? 'stopped' : 'completed',
    exit: stopped ? 1 : 0,
    stop_reason: refused[0] ?? (ended === 'completed' ? message.stop_reason : ended),
    denials,
    session: message.session_id,
  }
}
