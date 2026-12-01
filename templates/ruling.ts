import { newest } from '../sequencer/cited.ts'
import { ruled } from '../sequencer/rule.ts'
import { maybe } from '../sequencer/workspace.ts'
import type { PlanRow } from '../store/plans.ts'

export function ruling(root: string, plan: PlanRow): string {
  const text = [newest(maybe(root, plan.id, 'rulings.md') ?? ''), ruled(maybe(root, plan.id, 'issue.md') ?? '')]
    .map((r) => r.trim()).filter((r) => r !== '').join('\n\n')
  return text === '' ? '' : `\n\n# Ruling — apply this to your last answer\n\n${text}`
}
