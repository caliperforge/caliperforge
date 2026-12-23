import { expect, test } from 'vitest'
import { gitlinked } from '../gitlinked.ts'

const rows = (...lines: string[]): string => ['# t', '', '## Files', '', ...lines, '', '## Out of scope', ''].join('\n')

test("a commit SHA after submodule at is not the submodule's path", () => {
  const brief = rows('- `.gitmodules` (new)', '- `third_party/solana-keychain` (new)')
  for (const sha of ['f57181f88508c93c07dc4087dc8e530ab8a3cfd2', 'f57181f']) {
    expect(gitlinked(brief, `Add the third_party/solana-keychain submodule at ${sha}.`)).toBeNull()
  }
})

test('a path after submodule at needs its own row by .gitmodules', () => {
  const ask = 'Add a submodule at `vendor/lib`.'
  expect(gitlinked(rows('- `.gitmodules` (new)'), ask)).toEqual({
    span: 'vendor/lib',
    reason: 'vendor/lib is the submodule the ask adds; give it and .gitmodules each their own Files row',
  })
  expect(gitlinked(rows('- `vendor/lib` (new)'), ask)?.span).toBe('.gitmodules')
  expect(gitlinked(rows('- `.gitmodules` (new)', '- `vendor/lib` (new)'), ask)).toBeNull()
})

test('a dash-led word after init update is not a submodule path', () => {
  expect(gitlinked(rows('- `sequencer/gitlinked.ts`'), 'Run git submodule update --init --recursive.')).toBeNull()
})
