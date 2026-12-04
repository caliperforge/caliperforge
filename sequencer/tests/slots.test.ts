import { tmpdir } from 'node:os'
import { expect, test } from 'vitest'
import { npm } from '../checks.ts'

test('a check records only the command', () => {
  const seen: string[][] = []
  npm(['-e', ''], tmpdir(), 'node', undefined, (doing, detail) => void seen.push([doing, detail]))
  expect(seen).toEqual([['checks', 'node -e ']])
})

test('a check runs with the env it is given', () => {
  const ran = npm(['-e', 'process.stdout.write(process.env.CF_X ?? "unset")'], tmpdir(), 'node', undefined, undefined, { CF_X: 'set' })
  expect(ran.output).toBe('set')
})
