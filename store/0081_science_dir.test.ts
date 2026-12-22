import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { migrate, open } from './index.ts'
import { get, set } from './lanes.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

it('D5 0081 seeds science.dir and lets it hold a path', () => {
  const old = mkdtempSync(join(tmpdir(), 'cf-0169-'))
  for (const file of readdirSync(join(root, 'schema')).filter((f) => f.endsWith('.sql') && f < '0170')) {
    copyFileSync(join(root, 'schema', file), join(old, file))
  }
  const db = open(':memory:')
  migrate(db, old)
  expect(get(db, 'science.dir')).toBe('~/Documents/Claude/Projects/HQ/science')
  set(db, 'science.dir', '/tmp/x', 'ceo', '2026-10-03')
  expect(get(db, 'science.dir')).toBe('/tmp/x')
  expect(() => { set(db, 'brief.reads_left', '/tmp', 'ceo', '2026-10-03') }).toThrow(/CHECK constraint failed/)
})
