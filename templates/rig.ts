import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { npm } from '../sequencer/checks.ts'
import { gitBase, maybe, remote } from '../sequencer/workspace.ts'
import { measured } from './asked.ts'

const FUZZ_RIG = 'caliperforge/fuzz-rig'

export function rig(ask: string, plan: number): string | null {
  return measured(ask) && ask.includes(FUZZ_RIG) ? join(homedir(), 'cf_work/measure', String(plan)) : null
}

export function rigged(root: string, dir: string, plan: number): string | null {
  const job = maybe(root, plan, 'job.json')
  const out = job === null ? null : (JSON.parse(job) as { out: string }).out
  if (out !== null && !relative(dir, out).startsWith('..') && existsSync(join(out, 'job.exit'))) return null
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dirname(dir), { recursive: true })
  const cloned = npm(['clone', '-q', '--branch', 'main', remote(gitBase(root), FUZZ_RIG), dir], dirname(dir), 'git')
  if (!cloned.ok) return `git clone exited ${cloned.code}: ${cloned.output.trim()}`
  const deps = npm(['ci', '--include=dev'], dir)
  return deps.ok ? null : `npm ci exited ${deps.code}`
}
