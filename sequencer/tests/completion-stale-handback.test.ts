import { execFileSync } from 'node:child_process'
import { expect, test } from 'vitest'
import type { Packet } from '../../providers/kind.ts'
import { allEvents } from '../../store/events.ts'
import { resume } from '../../store/plans.ts'
import { verdictRows } from '../../store/verdict.ts'
import { tick } from '../index.ts'
import { maybe, put, srcDir } from '../workspace.ts'
import { approve, CARRIED, plan, stub, world, type World } from './world.ts'

const CANNOT = CARRIED.replace('id: D2\n    status: done', 'id: D2\n    status: cannot-be-done')

async function escalated(): Promise<World> {
  const w = world()
  approve(w.db, w.target)
  for (let at = 0; at < 4; at += 1) await tick(w.db, w.root, stub(CANNOT))
  expect(plan(w.db, 1)).toMatchObject({ state: 'blocked_on_ceo', step: 3 })
  return w
}

const refusals = (w: World): number => verdictRows(w.db, 1).filter((v) => v.rail_id === 'completion-audit' && v.outcome === 'refuse').length

test('cannot-be-done on a moved base goes back to step 2', async () => {
  const w = await escalated()
  const src = srcDir(w.root, 1)
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base moves'], { cwd: src })
  put(w.root, 1, 'base.sha', execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8' }))
  resume(w.db, 1)
  await tick(w.db, w.root, stub(CANNOT))
  expect(plan(w.db, 1)).toMatchObject({ step: 2 })
  expect(plan(w.db, 1).state).not.toBe('blocked_on_ceo')
  expect(allEvents(w.db).findLast((e) => e.plan === 1 && e.outcome === 'pass')?.message).toMatch(/^completion-audit: .*back to step 2 for a fresh hand-back$/)
  expect(refusals(w)).toBe(1)
  expect(maybe(w.root, 1, 'refusal.md')).toBeNull()
  const seen: Packet[] = []
  await tick(w.db, w.root, stub(CANNOT, 0, undefined, (p) => seen.push(p)))
  expect(seen.some((p) => p.tools.includes('Write'))).toBe(true)
})

test('a cannot-be-done hand-back on the same tree escalates again', async () => {
  const w = await escalated()
  resume(w.db, 1)
  expect((await tick(w.db, w.root, stub(CANNOT)))[0]).toMatchObject({ step: 3, outcome: 'needs_ceo', state: 'blocked_on_ceo', note: 'completion-audit: cannot-be-done: D2' })
  expect(refusals(w)).toBe(2)
})
