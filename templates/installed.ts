import { install, type Run, tail } from '../sequencer/checks.ts'
import type { Outcome } from '../sequencer/kind.ts'

export function installed(src: string, run: Run): Outcome | null {
  const deps = install(src, run)
  return deps?.ok === false ? { outcome: 'refuse', spans: ['measure.install'], note: `npm ci exited ${deps.code}: ${tail(deps.output)}` } : null
}
