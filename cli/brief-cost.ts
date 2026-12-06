import type { BriefWeek } from '../store/brief.ts'

export function briefCostSection(rows: BriefWeek[]): string {
  return 'brief_writer computed cost per landed ticket, last 7 d against the 7 d before\n' + rows.map((w, i) =>
    `  ${i === 0 ? 'last 7 d' : '7 d before'}\t${String(w.runs)} run(s)\t$${w.cost.toFixed(2)}\t${String(w.landed)} landed\t` +
    `${w.landed === 0 ? '-' : `$${(w.cost / w.landed).toFixed(2)}`} per landed\n`).join('')
}
