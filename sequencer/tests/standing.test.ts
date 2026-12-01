import { join } from 'node:path'
import { expect, test } from 'vitest'
import { gate } from '../../providers/claude-agent-sdk/index.ts'
import type { Packet } from '../../providers/kind.ts'
import { seat } from '../../runner/rules.ts'
import { at } from '../../templates/pr-path.ts'
import { STANDING } from '../brief.ts'
import { ran } from '../seat.ts'
import { granted } from '../standing.ts'
import { put } from '../workspace.ts'
import { CARRIED, PASS, plan, stub, world } from './world.ts'

const POSTHEAD = 'node tools/posthead.mjs'
const SUITE = 'node --test tests/*.test.js tests/*.test.mjs'
const LINE = `- the builder may run only \`${POSTHEAD}\` and \`${SUITE}\`, and no other shell command; no forced push`
const GRANTS = [`Bash(${POSTHEAD})`, `Bash(${SUITE})`]
const issue = (standing: string[]): string => ['# post', '', '## Out of scope', '', '- x', '', '## Standing', '', ...standing, ''].join('\n')

test('granted reads the commands a Standing line lets run', () => {
  expect(granted(issue([...STANDING, LINE, LINE]))).toEqual(GRANTS)
})

test('granted reads nothing from STANDING or outside Standing', () => {
  expect(granted(issue(STANDING))).toEqual([])
  expect(granted(`# post\n\n## Answer from the director\n\n${LINE}\n\n## Standing\n\n${STANDING.join('\n')}\n`)).toEqual([])
  expect(granted('# post\n')).toEqual([])
})

async function tools(step: number, standing: string[]): Promise<string[]> {
  const w = world()
  put(w.root, w.plan, 'issue.md', issue(standing))
  const seen: Packet[] = []
  await ran(w.db, w.root, plan(w.db, w.plan), at(step), stub(CARRIED, 0, PASS, (p) => seen.push(p)), 'the ask', false)
  return seen[0]?.tools ?? []
}

test('the builder packet carries the grants; step 1 does not', async () => {
  const plain = await tools(2, STANDING)
  expect(await tools(2, [...STANDING, LINE])).toEqual([...plain, ...GRANTS])
  expect(await tools(1, [...STANDING, LINE])).toEqual(await tools(1, STANDING))
})

function judged(command: string) {
  const tools = [...seat(join(import.meta.dirname, '../..'), 'web_specialist').manifest.tools, ...GRANTS]
  const p: Packet = { prompt: 'p', cwd: '/tmp', transcript: '/tmp/t.jsonl', model: 'claude-opus-5-5', effort: 'high', tools, refuse: () => null }
  return gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd: '/tmp' })
}

test('the gate admits a granted command and nothing beside it', () => {
  for (const command of [POSTHEAD, SUITE]) expect(judged(command)).toEqual({ continue: true })
  for (const command of ['node tools/other.mjs', `${POSTHEAD} && rm -rf blog`, 'node --test tests/a.test.mjs']) {
    expect(judged(command).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny',
      permissionDecisionReason: `ruling:seat.tools refuses the command ${JSON.stringify(command)}` })
  }
})
