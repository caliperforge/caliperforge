import { expect, test } from 'vitest'
import type { Db } from '../../store/index.ts'
import { logged } from '../../store/events.ts'
import { record } from '../../store/signals.ts'
import { drift } from '../drift.ts'
import { db, event, NOW, REGISTRY } from './drifting.ts'

const examples = REGISTRY.filter((e) => e.name === 'review_examples')
const OLD = '2026-09-20T10:00:00Z'
const ACCEPTED = 'a'.repeat(40)
const EARLIER = 'b'.repeat(40)

function accept(d: Db, at: string): void {
  logged(d, { plan: 1, kind: 'greptile.accepted', actor: 'ready', outcome: 'pass', message: 'm', pointer: `me/b@${ACCEPTED.slice(0, 12)}`, run: null }, at)
}

function grade(d: Db, head: string): void {
  record(d, { repo: 'me/b', pr: 1, kind: 'bot_review', author: 'greptile-apps[bot]', at: '2026-09-30T10:00:00Z', external_id: head, score: 4, plan: 1, head })
}

test('review_examples: idle with no greptile.accepted', () => {
  const d = db()
  event(d, OLD, 'examples.learned')
  expect(drift(d, examples, NOW)).toEqual([])
})

test('review_examples: idle when accepted predates learned', () => {
  const d = db()
  event(d, '2026-09-19T10:00:00Z', 'greptile.accepted')
  event(d, OLD, 'examples.learned')
  expect(drift(d, examples, NOW)).toEqual([])
})

test('review_examples: idle when only the accepted head is graded', () => {
  const d = db()
  event(d, OLD, 'examples.learned')
  grade(d, ACCEPTED)
  accept(d, '2026-10-01T10:00:00Z')
  expect(drift(d, examples, NOW)).toEqual([])
})

test('review_examples: stale when accepted is unlearned', () => {
  const d = db()
  event(d, OLD, 'examples.learned')
  grade(d, EARLIER)
  grade(d, ACCEPTED)
  accept(d, '2026-10-01T10:00:00Z')
  expect(drift(d, examples, NOW)).toEqual([{ name: 'review_examples', state: 'stale',
    detail: `newest events.at is ${OLD}, older than 7d`, newest: OLD }])
})

test('review_examples: silent with accepted and no learned', () => {
  const d = db()
  grade(d, EARLIER)
  accept(d, '2026-10-01T10:00:00Z')
  expect(drift(d, examples, NOW)).toEqual([{ name: 'review_examples', state: 'silent',
    detail: "no row in events WHERE kind = 'examples.learned'" }])
})
