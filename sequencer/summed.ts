import { carried } from '../rails/completion-audit/index.ts'
import { maybe } from './workspace.ts'

export function unsummed(root: string, plan: number): string | null {
  const handback = maybe(root, plan, 'step-2.handback.md') ?? ''
  const done = answered(handback)
  return done.length === 0 || summaryOf(handback) !== '' ? null : `step-2.handback.md answers ${done.join(', ')} with no summary: line`
}

export function answered(handback: string): string[] {
  const rows = carried(handback)
  return typeof rows === 'string' ? [] : [...rows].filter(([id, row]) => /^[GR]\d+$/.test(id) && row.status === 'done' && (row.pointer?.trim() ?? '') !== '').map(([id]) => id)
}

export function summaryOf(handback: string): string {
  return [...handback.matchAll(/^summary:(.*)$/gm)].at(-1)?.[1]?.trim() ?? ''
}
