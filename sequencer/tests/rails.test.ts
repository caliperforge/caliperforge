import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { undeleted } from '../undeleted.ts'

const BRIEF = ['# t', '', '## Files', '', '- `a/kept.ts`', '- `a/gone.ts` (deleted)', '', '## Out of scope', ''].join('\n')

function tree(): string {
  const src = mkdtempSync(join(tmpdir(), 'undeleted-'))
  mkdirSync(join(src, 'a'))
  for (const path of ['a/kept.ts', 'a/gone.ts']) writeFileSync(join(src, path), '')
  return src
}

test('a (deleted) row still in the tree is refused until it goes', () => {
  const src = tree()
  expect(undeleted(src, BRIEF)).toEqual({ outcome: 'refuse', spans: ['a/gone.ts'],
    note: 'deleted: a/gone.ts marked (deleted) in the brief and still in the tree; name each under ## Deleted in the hand-back' })
  rmSync(join(src, 'a/gone.ts'))
  expect(undeleted(src, BRIEF)).toBeNull()
})

test('a brief with no (deleted) row is not refused', () => {
  expect(undeleted(tree(), BRIEF.replace(' (deleted)', ''))).toBeNull()
})
