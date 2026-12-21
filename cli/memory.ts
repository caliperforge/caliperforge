import type { lastSpell } from '../store/readings.ts'

export function memorySection(s: ReturnType<typeof lastSpell>): string {
  if (s === undefined) return 'last memory wait\tnone\n'
  return `last memory wait\t${s.started}\t${s.ended === null ? 'still waiting' : `to ${s.ended}`}\tlowest ${String(s.lowest)} MB\n`
}

export function diskLine(gb: number): string {
  return `disk free\t${String(gb)} GB\n`
}
