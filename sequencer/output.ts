import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { PlanRow } from '../store/plans.ts'
import { labelled } from '../templates/asked.ts'
import { folderOf, work } from '../templates/folder.ts'
import { maybe, planDir } from './workspace.ts'

/** A research job's `**Output:**` folder made absolute, or null when the job is not research or names no folder under ~/cf_work/. */
export function output(root: string, plan: PlanRow): string | null {
  const named = labelled(maybe(root, plan.id, 'ask.md') ?? '', '**Output:**')
  return plan.template === 'research' && named !== undefined ? folderOf(named, plan.id) : null
}

/** Every folder strictly under ~/cf_work/ that the plan's ask, issue or rulings name, once each, and the plan's own `artifacts`, `~/cf_work/measure/<plan>` and long-job `out` folders once they exist. */
export function inputs(root: string, plan: number): string[] {
  const text = ['ask.md', 'issue.md', 'rulings.md'].map((name) => maybe(root, plan, name) ?? '').join('\n')
  const tokens = text.split(/[\s`'"()]+/).map((token) => token.replace(/[.,;:]+$/, ''))
  const job = maybe(root, plan, 'job.json')
  const out = job === null ? [] : [(JSON.parse(job) as { out: string }).out]
  const own = [join(planDir(root, plan), 'artifacts'), join(homedir(), 'cf_work/measure', String(plan)), ...out].filter((dir) => existsSync(dir))
  return [...new Set([...tokens.flatMap((token) => token.startsWith('~/') || isAbsolute(token) ? work(token) ?? [] : []), ...own])]
}

/** A review's Output folder and the plan's inputs as its reads, with Glob and Grep to search them, or nothing when there are none. */
export function granted(root: string, plan: number, out: string | undefined, tools: string[]): { reads?: string[]; tools?: string[] } {
  const reads = [...new Set([...out === undefined ? [] : [out], ...inputs(root, plan)])]
  return reads.length === 0 ? {} : { reads, tools: [...tools, 'Glob', 'Grep'] }
}
