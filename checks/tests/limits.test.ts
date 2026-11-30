import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { expect, test } from 'vitest'
import { lineOf, walk } from '../tree.ts'

const LIMIT = /^\s*(?:export )?const ([A-Z0-9_]*(?:WALL|CAP|CEILING|LIMIT|MAX|TIMEOUT|TURNS|MINUTES)[A-Z0-9_]*) = \d/gm
const ROW = /^\| `([^`:]+):\d+` \| `([A-Z0-9_]+)` \|/gm

function unwritten(root: string): string[] {
  const rows = new Set([...readFileSync(join(root, 'rules/limits.md'), 'utf8').matchAll(ROW)].map(([, path, name]) => `${String(path)} ${String(name)}`))
  return ['sequencer', 'templates', 'providers', 'store']
    .flatMap((dir) => walk(join(root, dir), (name) => name.endsWith('.ts') && !name.endsWith('.test.ts')))
    .map((path) => relative(root, path))
    .filter((path) => !path.split('/').includes('tests'))
    .flatMap((path) => {
      const text = readFileSync(join(root, path), 'utf8')
      return [...text.matchAll(LIMIT)]
        .filter(([, name]) => !rows.has(`${path} ${String(name)}`))
        .map((m) => `${path}:${String(lineOf(text, m.index + m[0].length))} ${String(m[1])}`)
    })
}

test('every limit constant has a row in rules/limits.md', () => {
  expect(unwritten(join(import.meta.dirname, '../..'))).toEqual([])
})

test('a limit with no row is unwritten until its row is added', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-limits-'))
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  put('sequencer/x.ts', 'export const FOO_WALL = 5\nconst CAP = vi.hoisted(() => 1)\nconst LIMITS = /x/\n')
  put('sequencer/tests/y.ts', 'export const Y_CAP = 1\n')
  put('sequencer/z.test.ts', 'const Z_CAP = 1\n')
  put('rules/limits.md', '')
  expect(unwritten(root)).toEqual(['sequencer/x.ts:1 FOO_WALL'])
  put('rules/limits.md', '| `sequencer/x.ts:9` | `FOO_WALL` | 5 | 0000000 | none | no reason given |\n')
  expect(unwritten(root)).toEqual([])
})
