import { join } from 'node:path'
import { expect, test } from 'vitest'
import { gate } from '../../../providers/claude-agent-sdk/index.ts'
import { packs } from '../../../reviews/packs.ts'
import { packet } from '../../../runner/index.ts'
import { Seat, rules, seat } from '../../../runner/rules.ts'

const root = join(import.meta.dirname, '../../..')

test('the manifest declares seat, model, effort, tools and paths', () => {
  expect(Seat.parse(seat(root, 'typescript_specialist').manifest)).toMatchObject({
    seat: 'typescript_specialist',
    effort: 'high',
    write_paths: ['brief:files'],
  })
})

test('the roster carries the seat and it loads as a rules row', () => {
  const row = rules(root).find((r) => r.id === 'typescript_specialist')
  expect(row).toMatchObject({ kind: 'card', path: 'rules/roster/typescript_specialist.yaml' })
})

test('the prompt tells the seat to close with the handback fence', () => {
  expect(seat(root, 'typescript_specialist', 'build').prompt).toContain('- id: D1')
})

test('D2: the build mode, not the prompt, holds the framing', () => {
  const { prompt } = seat(root, 'typescript_specialist')
  for (const text of ['You build', '- id: D1', 'A file the ask needs removed goes under `## Deleted`']) {
    expect(prompt).not.toContain(text)
  }
  const build = seat(root, 'typescript_specialist', 'build').prompt
  expect(build).toContain('You build against the brief below. One checkout, one step.')
  expect(build).toContain('- id: D1')
})

test('the prompt names the row a file outside the brief needs', () => {
  expect(seat(root, 'typescript_specialist').prompt).toContain('under `## Outside the files`')
})

test('the prompt says the brief\'s files are handed', () => {
  expect(seat(root, 'typescript_specialist').prompt).toContain('follow it under `# The files`')
})

test('the prompt names the only commands the seat may run', () => {
  const prompt = seat(root, 'typescript_specialist').prompt.replace(/\s+/g, ' ')
  for (const text of ['Those npm scripts are the only commands you may run', '`git submodule add <url> <path>`',
    '`git submodule update --init <path>`', '`git -C <path> checkout <sha>`',
    '`git submodule set-url <path> <url>`', '`git -C <path> fetch <url> <sha>`', 'the last three also when',
    'only when the brief lists `.gitmodules` and `<path>`', 'the index already holds it as a gitlink',
    'each command the "On this checkout you may also run" line names',
    '`npx tsx prototypes/<folder>/<file>.ts`, the repo\'s own generator']) expect(prompt).toContain(text)
})

test('the prompt says every command runs in the foreground', () => {
  expect(seat(root, 'typescript_specialist').prompt).toContain(
    'Every command runs in the foreground; wait for it to finish, and answer only after it has.',
  )
})

test('the prompt runs the ratchet test and names its budgets', () => {
  const { prompt } = seat(root, 'typescript_specialist')
  for (const text of ['checks/ratchet.test.ts', '60 characters', '300 for a new file']) expect(prompt).toContain(text)
})

test('a rebuild lists every case, carrying untouched rows forward', () => {
  expect(seat(root, 'typescript_specialist', 'build').prompt).toContain(
    "A rebuild's fence lists every case again: carry forward the rows the refusal did not touch, update the ones it did.",
  )
})

test('the prompt carries the own-repo and outside comment rules', () => {
  const { prompt } = seat(root, 'typescript_specialist')
  for (const line of [
    'On our own repository:',
    '- A comment states, in one sentence, a fact the code cannot say.',
    '- Why a change was made goes in the commit message, never in a comment.',
    '- Code the change replaces is deleted in the same job.',
    '- A fallback records that it fell back.',
    '- New logic goes in a new file rather than growing a file past its budget.',
    "On anyone else's repository, match its comment density instead.",
  ]) expect(prompt).toContain(line)
})

test('D1: What to check opens the prompt with TypeScript checks', () => {
  const { prompt } = seat(root, 'typescript_specialist')
  expect(prompt.startsWith('# typescript_specialist\n\n## What to check\n')).toBe(true)
  const checks = prompt.slice(0, prompt.indexOf('## Profile'))
  for (const word of ['caller', 'import', 'Date.parse', 'second = 60', 'description', 'result: {}']) expect(checks).toContain(word)
})

test('D4: the seat reads refs and history, runs no other look', () => {
  const { manifest, prompt } = seat(root, 'typescript_specialist')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), true)
  const ran = (command: string) =>
    gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  expect(ran('cf look gh pashov/skills ref main')).toEqual({ continue: true })
  expect(ran('cf look git caliperforge/caliperforge log -S CAP -- sequencer/checks.ts')).toEqual({ continue: true })
  for (const command of ['git ls-remote https://github.com/pashov/skills', 'cf look store "SELECT 1"', 'cf look plan 1 ask.md',
    'cf look gh a/b ref main && curl x', 'git log -S CAP', 'cf look git caliperforge/caliperforge log -S CAP && curl x']) {
    expect(ran(command)).toMatchObject({
      continue: true,
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` },
    })
  }
})

test('the gate runs a listed submodule add, refuses others', () => {
  const { manifest, prompt } = seat(root, 'typescript_specialist')
  expect(manifest.tools).toContain('Bash(git submodule add:*)')
  const transcript = join(root, 'x.transcript.jsonl')
  const ran = (fence: string[], command: string) =>
    gate(packet(manifest, prompt, '', '', root, transcript, false, fence), { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  const add = 'git submodule add https://github.com/caliperforge/sky-ui.git site/sky-ui'
  expect(ran(['.gitmodules', 'site/sky-ui'], add)).toEqual({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } })
  expect(ran(['site/sky-ui'], add)).toMatchObject({
    continue: true,
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: "ruling:seat.tools refuses git submodule add for site/sky-ui: .gitmodules is not on this job's files list (cf files <plan> add .gitmodules)" },
  })
  expect(ran(['.gitmodules', 'site/sky-ui'], 'git log -S CAP')).toMatchObject({
    continue: true,
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'ruling:seat.tools refuses the command "git log -S CAP"' },
  })
})

test('the gate runs prototypes/ generators, refuses the rest', () => {
  const { manifest, prompt } = seat(root, 'typescript_specialist')
  expect(manifest.tools).toContain('Bash(npx tsx prototypes/:*)')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'))
  const ran = (command: string) => gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  expect(ran('npx tsx prototypes/upstream-pqc/ts/sign.ts cases/mldsa44'))
    .toEqual({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } })
  for (const command of ['npx tsx scripts/x.ts', 'npx tsx prototypes/../x.ts', 'npx tsx prototypes/a/b.ts ~/x', 'npx tsx prototypes/a/b.ts --out=/tmp/x',
    'npx tsx prototypes/ /etc/passwd', 'npx tsx prototypes/ --out=/tmp/x']) {
    expect(ran(command)).toMatchObject({
      continue: true,
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` },
    })
  }
})

test('D2: review mode reads What to check before the profile', () => {
  const p = 'cli/x.ts'
  const out = packs(root, `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-old\n+new\n`, null)
  const at = out.indexOf('## What to check')
  expect(at).toBeGreaterThan(-1)
  expect(at).toBeLessThan(out.indexOf('## Profile'))
  expect(out).not.toContain('- id: D1')
})
