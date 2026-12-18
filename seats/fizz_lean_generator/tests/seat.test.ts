import { appendFileSync, cpSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { seat } from '../../../runner/rules.ts'
import { staffed } from '../../../sequencer/staffing.ts'

const root = join(import.meta.dirname, '../../..')
const TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Agent', 'Bash(pwd)', 'Bash(forge:*)', 'Bash(FOUNDRY_PROFILE=fuzz forge:*)', 'Bash(medusa:*)',
  'Bash(echidna:*)', 'Bash(node:*)', 'Bash(bash:*)', 'Bash(python3:*)']

function copied(): string {
  const tree = mkdtempSync(join(tmpdir(), 'cf-fizz-lean-generator-'))
  for (const dir of ['rules', 'seats']) cpSync(join(root, dir), join(tree, dir), { recursive: true })
  return tree
}

test('D1: the manifest loads past its digests', () => {
  expect(seat(root, 'fizz_lean_generator').manifest).toEqual({
    seat: 'fizz_lean_generator', model: 'claude-opus-5-5', effort: 'high', tools: TOOLS,
    reads: ['seats/fizz_lean_generator/skill', '~/.claude/skills/fizz'],
    write_paths: ['test/fizz', 'medusa.json', 'PROPERTIES.md', 'echidna.yaml', 'foundry.toml'],
  })
})

test('D2: both lean keys staff the lean seat, fizz stays fizz', () => {
  expect(staffed(root, 'bench', 1, 'fizz_lean')).toEqual({ seat: 'fizz_lean_generator' })
  expect(staffed(root, 'bench', 1, 'fizz_lean_v5')).toEqual({ seat: 'fizz_lean_generator' })
  expect(staffed(root, 'bench', 1, 'fizz')).toEqual({ seat: 'fizz_generator' })
})

test('D6: a drifted fizz_lean_generator prompt is refused', () => {
  const tree = copied()
  appendFileSync(join(tree, 'seats/fizz_lean_generator/prompt.md'), '\n')
  expect(() => seat(tree, 'fizz_lean_generator')).toThrow(/prompt does not match its digest/)
})
