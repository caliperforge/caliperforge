import { expect, test } from 'vitest'
import { logged } from '../../store/events.ts'
import type { Db } from '../../store/index.ts'
import { drift } from '../drift.ts'
import { db, NOW, REGISTRY } from './drifting.ts'

const line = REGISTRY.filter((e) => e.name === 'ci_private_actions')

function seeded(kind: string, outcome: 'escalate' | 'pass', message: string): Db {
  const d = db()
  logged(d, { plan: 1, kind, actor: 'ready', outcome, message, pointer: null, run: null }, '2026-10-02 10:00:00')
  return d
}

test('a private-Actions escalation is seen', () => {
  expect(line).toHaveLength(1)
  expect(drift(seeded('ready', 'escalate', 'a/b is private and ci.private_actions is 0'), line, NOW)[0]?.state).toBe('seen')
})

test('a ran-no-workflow timeout is not counted', () => {
  expect(drift(seeded('ready', 'escalate', 'caliperforge/x ran no .github/workflows/ at abc123def456 in 10 ticks'), line, NOW))
    .toEqual([])
})

test('a ready_proof wait counts only when it names a private repo', () => {
  expect(drift(seeded('stuck', 'pass', 'waits: ready_proof'), line, NOW)).toEqual([])
  expect(drift(seeded('stuck', 'pass', 'waits: ready_proof; a/b is private'), line, NOW)[0]?.state).toBe('seen')
})

test('a private escalation is quiet once ci.private_actions is 1', () => {
  const d = seeded('ready', 'escalate', 'a/b is private and ci.private_actions is 0')
  d.exec("UPDATE settings SET value = '1' WHERE key = 'ci.private_actions'")
  expect(drift(d, line, NOW)).toEqual([])
})
