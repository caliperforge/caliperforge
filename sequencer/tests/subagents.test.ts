import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { sessionDir, split } from '../subagents.ts'

const FIXTURES = join(import.meta.dirname, 'fixtures/subagents')

function seeded(): string {
  const projects = join(mkdtempSync(join(tmpdir(), 'cf-subagents-')), 'projects')
  mkdirSync(join(projects, '-x/s1'), { recursive: true })
  return projects
}

test('D1 split counts main, then each sub-agent by name', () => {
  expect(split(join(FIXTURES, 'main.transcript.jsonl'), FIXTURES)).toEqual([
    { file: 'main.transcript.jsonl', description: 'main', input: 30, write: 300, read: 3000, output: 12, turns: 2 },
    { file: 'agent-a1.jsonl', description: 'read the target', input: 3, write: 30, read: 300, output: 4, turns: 1 },
    { file: 'agent-a2.jsonl', description: 'write the harness', input: 10, write: 100, read: 1000, output: 12, turns: 2 },
  ])
})

test('D4 sessionDir finds the session under any slug, else null', () => {
  const projects = seeded()
  mkdirSync(join(projects, '-a'))
  expect(sessionDir(projects, 's1')).toBe(join(projects, '-x/s1'))
  expect(sessionDir(projects, 's2')).toBeNull()
  expect(sessionDir(projects, null)).toBeNull()
})
