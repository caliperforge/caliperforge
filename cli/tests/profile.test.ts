import { join } from 'node:path'
import { expect, test } from 'vitest'
import { profiled } from '../../templates/profile.ts'

const FIXTURE = join(import.meta.dirname, '../../store/fixtures/profiled.transcript.jsonl')

test('D2 two Read calls under one message id both count', () => {
  expect(profiled(FIXTURE)).toMatch(/^calls Read 2\n.*^read 2 \/repo\/medusa\.log\n/ms)
})

test('D3 one id counts once at its largest, sub-agents not main', () => {
  expect(profiled(FIXTURE).split('\n')[0]).toBe('tokens 765  cash $0.43  main 87%')
})
