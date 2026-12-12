import { join } from 'node:path'
import { expect, test } from 'vitest'
import { packet } from '../../../runner/index.ts'
import { seat } from '../../../runner/rules.ts'
import { gate } from '../index.ts'

const root = join(import.meta.dirname, '../../..')

test('the measurer gate refuses modal run', () => {
  const { manifest, prompt } = seat(root, 'measurer')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'), true)
  expect(gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'modal run app.py --train a=b' } } as never)).toMatchObject({
    continue: true, hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('ruling:seat.tools') as string },
  })
})
