import type { PlanRow } from '../store/plans.ts'
import { maybe } from './workspace.ts'

interface Ruled { why: string; answer?: string | undefined; files?: string | undefined; overrules?: string | undefined }

export function reds(root: string, plan: PlanRow): string[] | null {
  const text = maybe(root, plan.id, 'refusal.md') ?? ''
  const rows = (/^spans:\n((?: {2}.*(?:\n|$))*)/m.exec(text)?.[1] ?? '').split('\n').filter((l) => l.startsWith('  - ')).map((l) => l.slice(4))
  return text.startsWith(`step ${String(plan.step)} ready `) && rows.length > 0 && rows.every((r) => r.startsWith('ci.red ')) ? rows : null
}

/** The red spans neither `overrules` holds nor `answer` names as overruled; null unless the stop is a ready one on red CI alone. */
export function unexcused(root: string, plan: PlanRow, answer: string, overrules: string[]): string[] | null {
  return reds(root, plan)?.filter((r) => !overrules.includes(r) && !answer.includes(`${r} overruled`)) ?? null
}

export const overruled = (m: Ruled): string[] => m.overrules?.split(',').map((s) => s.trim()) ?? []

export function lacked(root: string, plan: PlanRow, m: Ruled): string | null {
  const lacks = m.overrules !== undefined || m.files === 'none' ? unexcused(root, plan, m.answer ?? '', overruled(m)) ?? [] : []
  return lacks.length > 0 ? `rule did not apply, overrules: lacks ${lacks.join(', ')}: ${m.why}` : null
}
