import { join } from 'node:path'
import { expect, test } from 'vitest'
import { log } from './desk.ts'
import { logged } from './events.ts'
import { migrate, open, type Db } from './index.ts'
import { landedIn, spanOf } from './packet.ts'
import { refusalAt } from './refusals.ts'

const [FROM, TO, AT] = ['2026-11-06', '2026-11-12', '2026-11-10 12:00:00']

function week(): Db {
  const db = open(':memory:')
  migrate(db, join(import.meta.dirname, '..', 'schema'))
  const d = 'd'.repeat(64)
  db.exec(`INSERT INTO plans (id, pipe_id, template, state, queued_at, step, retries, title, lane, seat, origin, head_digest) VALUES
      (1, 1, 'comms', 'done', '${AT}', 0, 0, 'growth ${TO}', NULL, NULL, NULL, NULL),
      (2, 1, 'pr_path', 'done', '${AT}', 0, 0, '${'t'.repeat(500)}', 'machine', 'typescript_specialist', 'https://github.com/r/issues/2', '${d}');
    INSERT INTO approvals (subject_kind, subject_id, subject_digest, who, decision, approved_at) VALUES ('plan', 2, '${d}', 'gates', 'approved', '${AT}');
    INSERT INTO tickets (repo, number, title, lane, opened_at) VALUES ('r', 1, 'Drift: hq is off', 'machine', '${AT}')`)
  for (let n = 0; n < 500; n += 1) {
    logged(db, { plan: 1, kind: 'hold', actor: 'director', outcome: 'pass', message: `${String(n)} ${'w'.repeat(2000)}`, pointer: null, run: null }, AT)
  }
  for (let n = 0; n < 200; n += 1) refusalAt(db, 2, 0, AT)
  log(db, '2026-11-08', [{ title: 'a'.repeat(1000), what: 'b', lesson: 'c'.repeat(700), fix: '', status: 'noted' }])
  return db
}

test('a span keeps the newest 60 decisions and refusals, cut', () => {
  const span = spanOf(week(), FROM, TO)
  expect(span.decisions.map((d) => d.why.split(' ')[0])).toEqual([...Array(60).keys()].map((i) => String(440 + i)))
  expect(span.decisions.map((d) => d.why.length)).toEqual(Array(60).fill(400))
  expect(span.refusals.map((r) => [r.id, r.title?.length])).toEqual([...Array(60).keys()].map((i) => [141 + i, 400]))
  expect([span.decisions_total, span.refusals_total]).toEqual([500, 200])
  expect(span.learnings).toEqual([{ date: '2026-11-08', items: [{ title: 'a'.repeat(600), what: 'b', lesson: 'c'.repeat(600), fix: '', status: 'noted' }] }])
})

test('a full span fits 120,000 bytes with landed and drift whole', () => {
  const db = week()
  const span = spanOf(db, FROM, TO)
  expect(Buffer.byteLength(JSON.stringify(span))).toBeLessThan(120000)
  expect(span.landed).toEqual(landedIn(db, FROM, TO))
  expect(span.landed).toMatchObject([{ plan: 2, title: 't'.repeat(500) }])
  expect(span.drift).toMatchObject([{ number: 1, title: 'Drift: hq is off' }])
})
