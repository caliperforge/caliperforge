import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import type { Packet } from '../../providers/kind.ts'
import { holdOf } from '../../store/holds.ts'
import { tick } from '../index.ts'
import { reviewedIn } from '../reviewer.ts'
import { approve, CARRIED, PASS, plan, stub, world } from './world.ts'

vi.mock('../route.ts', async (importOriginal) => ({
  ...await importOriginal<object>(),
  languageFor: () => 'cobol',
}))

test('D2 a language with no build seat holds for the director', async () => {
  const w = world()
  approve(w.db, w.target)
  const packets: Packet[] = []
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED, 0, PASS, (p) => packets.push(p)))
  expect(plan(w.db, 1).state).toBe('blocked_on_ceo')
  expect(holdOf(w.db, 1)).toEqual({ held_by: 'coo', held_why: 'no cobol build seat' })
  expect(packets.filter((p) => p.tools.includes('Write'))).toEqual([])
})

function diff(files: Record<string, number>): string {
  return Object.entries(files).map(([path, n]) =>
    `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${String(n)} @@\n${'+x\n'.repeat(n)}`).join('')
}

test.each([
  { files: { 'src/lib.rs': 8, 'main.go': 2 }, review: 'rust' },
  { files: { 'src/lib.rs': 2, 'main.go': 8 }, review: 'go' },
  { files: { 'src/lib.rs': 5, 'main.go': 5 }, review: 'go' },
  { files: { 'src/lib.rs': 5, 'README.txt': 5 }, review: 'go' },
  { files: { 'tests/big.rs': 50, 'main.go': 3, 'src/lib.rs': 1 }, review: 'go' },
])('step 4 keyed go reviews $files in $review', ({ files, review }) => {
  expect(reviewedIn(join(import.meta.dirname, '../..'), diff(files), 'acme/widget', 'go')).toBe(review)
})
