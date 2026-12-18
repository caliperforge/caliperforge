import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { planDir } from '../sequencer/workspace.ts'
import { BATCHES, STOPPED, stoppedAt } from './plan.ts'

const PHASES = ['context', 'scaffold', 'coverage', 'invariants']

function resuming(root: string, plan: number): { handoffs: string; next: number; phase: string } | null {
  const handoffs = join(planDir(root, plan), 'src/test/fizz/fizz_data/handoff')
  if (!existsSync(handoffs)) return null
  const stopped = stoppedAt(handoffs)
  const next = stopped === null ? 0 : PHASES.indexOf(stopped.phase) + 1
  return { handoffs, next, phase: PHASES[next] ?? 'end' }
}

export const resumesAt = (root: string, plan: number): string | null => resuming(root, plan)?.phase ?? null

export function restartAt(root: string, plan: number, phase: string): void {
  const at = resuming(root, plan)
  if (at === null) throw new Error(`plan ${String(plan)} has no lean handoff to restart`)
  const to = PHASES.indexOf(phase)
  if (to === -1) throw new Error(`no lean phase ${phase}: ${PHASES.join(', ')}`)
  if (to > at.next) throw new Error(`plan ${String(plan)} resumes at ${at.phase}, before ${phase}`)
  rmSync(join(at.handoffs, BATCHES), { force: true })
  const path = join(at.handoffs, STOPPED)
  if (to === 0) rmSync(path, { force: true })
  else writeFileSync(path, JSON.stringify({ ...stoppedAt(at.handoffs), phase: PHASES[to - 1] }))
}
