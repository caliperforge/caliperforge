import { join } from 'node:path'
import { expect, test } from 'vitest'
import { gate } from '../../../providers/claude-agent-sdk/index.ts'
import { packs } from '../../../reviews/packs.ts'
import { packet } from '../../../runner/index.ts'
import { seat } from '../../../runner/rules.ts'
import { languageSeat } from '../../../runner/tests/language-seat.ts'

const root = join(import.meta.dirname, '../../..')

languageSeat({
  seat: 'lua_specialist',
  language: 'lua',
  commands: ['Bash(just:*)', 'Bash(luajit:*)', 'Bash(luacheck:*)', 'Bash(busted:*)', 'Bash(git submodule add:*)'],
  allowed: ['just --justfile lua/Justfile test', 'just --justfile lua/Justfile lint', 'luacheck lua/pay_kit', 'luajit tests/run.lua'],
  listed: 'lua/pay_kit/internal/config.lua',
  beside: 'ruby/lib/pay_kit/config.rb',
  mode: 'build',
})

test('the prompt says every test run is in the foreground', () => {
  expect(seat(root, 'lua_specialist').prompt).toContain('Every test run is in the foreground; wait for it to finish.')
})

test('D1: the build mode, not the prompt, holds the framing', () => {
  const { prompt } = seat(root, 'lua_specialist')
  for (const text of ['You build', '- id: D1', 'A file the ask needs removed goes under `## Deleted`']) {
    expect(prompt).not.toContain(text)
  }
})

test('D1: What to check opens the prompt with the Lua checks', () => {
  const { prompt } = seat(root, 'lua_specialist')
  expect(prompt.startsWith('# lua_specialist\n\n## What to check\n')).toBe(true)
  const checks = prompt.slice(0, prompt.indexOf('## Profile'))
  for (const word of ['reference implementation', 'luacheck']) expect(checks).toContain(word)
})

test('D2: review mode reads What to check before the profile', () => {
  const p = 'lua/pay.lua'
  const out = packs(root, `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-old\n+new\n`, null)
  const at = out.indexOf('## What to check')
  expect(at).toBeGreaterThan(-1)
  expect(at).toBeLessThan(out.indexOf('## Profile'))
})

test("a listed submodule's fetch and pin pass the gate", () => {
  const { manifest, prompt } = seat(root, 'lua_specialist')
  const ran = (fence: string[], command: string) =>
    gate(packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), false, fence), { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  const dir = 'third_party/solana-keychain'
  const sha = '554715b9010eb3bf815b42acba2d11ef3e01da21'
  for (const [command, verb] of [
    [`git -C ${dir} fetch https://github.com/solana-foundation/solana-keychain.git ${sha}`, 'git fetch'],
    [`git -C ${dir} checkout ${sha}`, 'git checkout'],
  ] as const) {
    expect(ran(['.gitmodules', dir], command)).toEqual({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } })
    expect(ran([dir], command)).toMatchObject({
      continue: true,
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses ${verb} for ${dir}: .gitmodules is not on this job's files list (cf files <plan> add .gitmodules)` },
    })
  }
})
