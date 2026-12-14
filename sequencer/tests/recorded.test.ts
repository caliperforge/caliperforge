import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import type { Fired } from '../../providers/kind.ts'
import { planRow } from '../../runner/index.ts'
import { load, seat } from '../../runner/rules.ts'
import { eventsAfter, newestRun } from '../../store/events.ts'
import type { Db } from '../../store/index.ts'
import { runOf } from '../../store/runs.ts'
import { recorded } from '../seat.ts'

const root = join(import.meta.dirname, '../..')

const fired = (usage: Fired['usage']): Fired =>
  ({ text: '', transcript_path: '/tmp/cf-recorded.transcript.jsonl', usage, seconds: 1, ended: 'completed', exit: 0, stop_reason: 'end_turn', denials: 0 })

const newest = (db: Db, column: string): unknown => runOf(db, newestRun(db))[column]

test('recorded() writes the fire\'s cost, or NULL when it has none', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const { manifest, hash } = seat(root, 'typescript_specialist')
  const cost = (usage: Fired['usage']): unknown => {
    recorded(db, plan, 2, 'typescript_specialist', hash, 'claude-agent-sdk', manifest, fired(usage))
    return newest(db, 'cost_usd')
  }
  expect(cost({ input: 1, cache: 2, output: 3, cost: 0.42 })).toBe(0.42)
  expect(cost({ input: 1, cache: 2, output: 3 })).toBeNull()
})

test('D2 recorded() writes the mode, or NULL without one', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const { manifest, hash } = seat(root, 'typescript_specialist')
  recorded(db, plan, 2, 'typescript_specialist', hash, 'claude-agent-sdk', manifest, fired({ input: 1, cache: 0, output: 0 }), 'fix')
  expect(newest(db, 'mode')).toBe('fix')
  recorded(db, plan, 2, 'typescript_specialist', hash, 'claude-agent-sdk', manifest, fired({ input: 1, cache: 0, output: 0 }))
  expect(newest(db, 'mode')).toBeNull()
})

test('D4 recorded() writes the staffed seat, or NULL without one', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const { manifest, hash } = seat(root, 'typescript_specialist')
  recorded(db, plan, 1, 'typescript_specialist', hash, 'claude-agent-sdk', manifest, fired({ input: 1, cache: 0, output: 0 }), undefined, 'brief_writer')
  expect(newest(db, 'staffed')).toBe('brief_writer')
  recorded(db, plan, 1, 'typescript_specialist', hash, 'claude-agent-sdk', manifest, fired({ input: 1, cache: 0, output: 0 }))
  expect(newest(db, 'staffed')).toBeNull()
})

test('a fetcher run that called WebSearch logs one event', () => {
  const db = fresh(join(root, 'schema'))
  load(db, root)
  const plan = planRow(db)
  const dir = mkdtempSync(join(tmpdir(), 'cf-recorded-'))
  const fire = (name: string, tool: string): void => {
    const path = join(dir, `${name}-${tool}.transcript.jsonl`)
    writeFileSync(path, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: tool, input: {} }] } }))
    const { manifest, hash } = seat(root, name)
    recorded(db, plan, 1, name, hash, 'claude-agent-sdk', manifest, { ...fired({ input: 1, cache: 0, output: 0 }), transcript_path: path })
  }
  fire('fetcher', 'WebSearch')
  const run = newestRun(db)
  fire('fetcher', 'WebFetch')
  fire('account_lead', 'WebSearch')
  expect(eventsAfter(db, 0).filter((e) => e.kind === 'fetcher.websearch'))
    .toEqual([{ plan, kind: 'fetcher.websearch', actor: 'fetcher', outcome: 'pass', message: 'WebSearch', pointer: null, run }])
})
