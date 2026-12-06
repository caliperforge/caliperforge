import type { Share } from '../store/brief.ts'

function share(s: Share): string {
  return `${s.total === 0 ? '-' : `${String(Math.round(s.tail * 100 / s.total))}%`} of $${s.total.toFixed(2)}`
}

export function tailLine(t: { week: Share; last: Share }): string {
  return `spend on jobs over 6 runs\tthis week ${share(t.week)}\tlast week ${share(t.last)}\n`
}
