import type { SyncHookJSONOutput } from '@anthropic-ai/claude-agent-sdk'

/** The CLI's own checks hold no pattern for a pin or a worktree and treat `.gitmodules` as sensitive, so what the gate admits of any is allowed outright. */
export function allow(): SyncHookJSONOutput {
  return { continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }
}
