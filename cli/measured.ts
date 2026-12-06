import type { Week } from '../store/brief.ts'

function perPlan(w: Week): string {
  return `${String(w.runs)} run(s)/${String(w.plans)} plan(s) = ${w.plans === 0 ? '-' : (w.runs / w.plans).toFixed(1)}`
}

export function measureLine([now, before]: [Week, Week]): string {
  return `measurer runs per measure plan\tthis week ${perPlan(now)}\tweek before ${perPlan(before)}\n`
}
