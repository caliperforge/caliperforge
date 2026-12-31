import { join } from 'node:path'
import { expect, test } from 'vitest'
import { packs } from '../../../reviews/packs.ts'
import { seat } from '../../../runner/rules.ts'
import { languageSeat } from '../../../runner/tests/language-seat.ts'

languageSeat({
  seat: 'python_specialist',
  language: 'python',
  model: 'claude-opus-5-6',
  commands: ['Bash(uv run:*)', 'Bash(uv sync:*)', 'Bash(just:*)', 'Bash(git submodule add:*)'],
  allowed: [
    'uv run --no-project --with pytest python -m pytest tests/test_smoke_leak.py',
    'just --justfile python/Justfile test',
    'uv run --directory python pytest',
    'uv run --directory python ruff check',
    'uv sync --directory python --extra dev',
  ],
  listed: 'python/src/solana_pay_kit/config.py',
  beside: 'ruby/lib/pay_kit/config.rb',
  mode: 'build',
})

test('the prompt says every command runs in the foreground', () => {
  expect(seat(join(import.meta.dirname, '../../..'), 'python_specialist').prompt).toContain(
    'Every command runs in the foreground; wait for it to finish, and answer only after it has.',
  )
})

test('D1: the prompt names pytest for a tree with no project', () => {
  const prompt = seat(join(import.meta.dirname, '../../..'), 'python_specialist').prompt.replace(/\s+/g, ' ')
  const at = prompt.indexOf(
    'run the changed tests from the root as `uv run --no-project --with pytest python -m pytest <the test files>`.',
  )
  expect(at).toBeGreaterThan(prompt.indexOf('`uv run --directory <folder> pyright`.'))
  expect(at).toBeLessThan(prompt.indexOf('Do not run `ruff format`'))
})

test('D2: the prompt names the submodule commands', () => {
  const prompt = seat(join(import.meta.dirname, '../../..'), 'python_specialist').prompt.replace(/\s+/g, ' ')
  for (const words of [
    '`git submodule add <url> <path>`',
    '`git submodule update --init <path>`',
    '`git -C <path> checkout <sha>`',
    '`git submodule set-url <path> <url>`',
    '`git -C <path> fetch <url> <sha>`',
    'the last three also when',
    'only when the brief lists `.gitmodules` and `<path>`',
    'the index already holds it as a gitlink',
  ])
    expect(prompt).toContain(words)
  expect(prompt).not.toContain('lib/<name>')
})

test('the prompt names no pay-kit or Solana rule', () => {
  expect(seat(join(import.meta.dirname, '../../..'), 'python_specialist').prompt).not.toMatch(/pay-kit|Pay-kit|Solana/)
})

test('D1: What to check opens the prompt with the Python checks', () => {
  const { prompt } = seat(join(import.meta.dirname, '../../..'), 'python_specialist')
  expect(prompt.startsWith('# python_specialist\n\n## What to check\n')).toBe(true)
  const checks = prompt.slice(0, prompt.indexOf('## Profile'))
  for (const word of ['reference implementation', 'ruff', 'pyright']) expect(checks).toContain(word)
})

test('D2: review mode reads What to check before the profile', () => {
  const p = 'python/client.py'
  const out = packs(join(import.meta.dirname, '../../..'), `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-old\n+new\n`, null)
  const at = out.indexOf('## What to check')
  expect(at).toBeGreaterThan(-1)
  expect(at).toBeLessThan(out.indexOf('## Profile'))
})
