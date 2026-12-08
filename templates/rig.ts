import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { npm } from '../sequencer/checks.ts'
import { homeOf } from '../sequencer/home.ts'
import { gitBase, maybe, remote } from '../sequencer/workspace.ts'
import { alive } from '../store/leases.ts'
import type { PlanRow } from '../store/plans.ts'
import { measured } from './asked.ts'

const FUZZ_RIG = 'caliperforge/fuzz-rig'

export const measure = (plan: number): string => join(homedir(), 'cf_work/measure', String(plan))

export const jobOut = (plan: number): string => join(homedir(), `cf_work/out-${String(plan)}`)

const cut = (dir: string): string => existsSync(join(dir, 'rig/.git')) ? join(dir, 'rig') : dir

export function rig(ask: string, plan: PlanRow): string | null {
  return measured(ask) && (ask.includes(FUZZ_RIG) || homeOf(plan) === FUZZ_RIG) ? cut(measure(plan.id)) : null
}

/** Cuts the checkout into the plan's measure folder, or into its `rig/` while the folder holds a job's output or a running job. */
export function rigged(root: string, plan: number): string | null {
  const dir = measure(plan)
  const text = maybe(root, plan, 'job.json')
  const job = text === null ? null : JSON.parse(text) as { out: string; pid: number }
  const kept = cut(dir) !== dir || (job !== null && (!relative(dir, job.out).startsWith('..') || alive(-job.pid)))
    || (existsSync(dir) && readdirSync(dir).some((name) => existsSync(join(dir, name, 'job.log'))))
  const into = kept ? join(dir, 'rig') : dir
  rmSync(into, { recursive: true, force: true })
  mkdirSync(dirname(into), { recursive: true })
  const cloned = npm(['clone', '-q', '--branch', 'main', remote(gitBase(root), FUZZ_RIG), into], dirname(into), 'git')
  if (!cloned.ok) return `git clone exited ${cloned.code}: ${cloned.output.trim()}`
  const deps = npm(['ci', '--include=dev'], into)
  return deps.ok ? null : `npm ci exited ${deps.code}`
}
