import { judge, MISSING, type Gh } from '../rails/ci-green/index.ts'
import { parse } from '../rails/diff.ts'
import { setting } from '../store/drift.ts'
import { logged, pointers } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { busy } from '../store/now.ts'
import type { PlanRow } from '../store/plans.ts'
import { addReading } from '../store/readings.ts'
import { entries, type Failure } from './checks.ts'
import { forkOf, homeOf, kernelPlan } from './home.ts'
import type { Outcome } from './kind.ts'
import { subprojects } from './loose.ts'
import { carries, headOf, holding, unfinished, WIRE, workflows, type Wire } from './push.ts'
import { firstLine, gone } from './unpolled.ts'
import { diffOf, srcDir } from './workspace.ts'

/** The settings row that moves step 3's suite off this laptop: `ci`, or anything else for the laptop. */
export const WHERE = 'checks.where'

/** Ticks a pushed head is given for its first run to show before the laptop runs the suite instead. */
export const SHOWS = 5

/** Ticks a run is given to finish. Our suite takes about 23 minutes on GitHub. */
const RUNS = 60

const WAITS = 'ci.waits.checks'

const TAIL = 80

const RED = /\/actions\/runs\/(\d+) ci\.red$/

const STAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z ?/

/** Colour codes, as raw escape codes or as the `^[` text GitHub's log prints for them. */
const ANSI = new RegExp(`(?:${String.fromCharCode(27)}|\\^\\[)\\[[0-9;]*m`, 'g')

const SCRIPT = /npm run (\w+)/

const EXIT = /exit code (\d+)/

type Ci = { wait: Outcome } | { failed: Failure | null; at: string } | { fallback: true }

/**
 * Our own repo's suite runs on GitHub at the branch head instead of on the laptop. The head is committed and
 * force-sent to the job's own branch, which carries no pull request and is re-cut from main when main moves
 * under it, and the runs at that sha are the checks. Null hands the whole suite back to the laptop: the switch
 * is off, the repo runs no workflow, or the diff touches a Python subproject, whose gates CI does not run.
 * `fallback` runs only the job's own tests there: the push or the listing failed, no run showed within `SHOWS`
 * ticks, or one ran past `RUNS`.
 */
export function ciChecks(db: Db, root: string, plan: PlanRow, wire: Wire = WIRE): Ci | null {
  if (setting(db, WHERE) !== 'ci' || !kernelPlan(plan) || !workflows(srcDir(root, plan.id))) return null
  if (subprojects(srcDir(root, plan.id), parse(diffOf(root, plan.id)).map((f) => f.path)).length > 0) return null
  let pointer = ''
  try {
    const fork = forkOf(root, plan) ?? homeOf(plan)
    const head = headOf(root, plan.id)
    pointer = `${fork}:${head.branch}`
    if (pointers(db, 'gone').includes(pointer)) return { fallback: true }
    wire.send(head.dir, `+${head.branch}`)
    const { verdict, board } = judge({ fork, branch: head.branch, sha: head.sha }, { body: '', commits: [] }, [], wire.runs)
    const at = `${fork}@${head.sha.slice(0, 12)}`
    const waiting = unfinished(verdict.spans)
    if (waiting !== null) {
      const window = carries(verdict.spans, MISSING) ? SHOWS : RUNS
      const hold = holding(root, plan.id, head.sha, verdict.spans, `${at} ${waiting}`, window, WAITS)
      if (hold === null) return { fallback: true }
      busy(db, plan.id, 'waiting on CI', hold.note)
      return { wait: hold }
    }
    for (const r of board) {
      if (r.seconds !== undefined) addReading(db, { at: new Date().toISOString(), reading: 'ci_github', cause: r.workflow, value: r.seconds, detail: r.url ?? null })
    }
    if (carries(verdict.spans, 'ci.unreadable')) return { fallback: true }
    return { failed: verdict.outcome === 'pass' ? null : failure(srcDir(root, plan.id), fork, verdict.spans, wire.runs), at }
  } catch (error) {
    if (!gone(db, plan.id, pointer, error)) {
      logged(db, { plan: plan.id, kind: 'swallowed', actor: 'ciChecks', outcome: 'pass', message: firstLine(error), pointer: null, run: null })
    }
    return { fallback: true }
  }
}

/** The first red run's failed step, read as the laptop's own failure: the script it ran and the tests it named. */
function failure(src: string, fork: string, spans: string[], gh: Gh): Failure {
  const span = spans.find((s) => RED.test(s)) ?? ''
  const url = span.split(' ')[0] ?? fork
  const id = RED.exec(span)?.[1]
  const cells = (id === undefined ? '' : gh(['run', 'view', id, '--repo', fork, '--log-failed'])).split('\n').map((l) => l.split('\t'))
  const step = cells.find((c) => c.length >= 3)?.[1] ?? 'CI'
  const output = cells.map((c) => (c.length >= 3 ? c.slice(2).join('\t') : c.join('\t')).replace(STAMP, '').replace(ANSI, '')).join('\n')
  const script = SCRIPT.exec(step)?.[1] ?? step
  return {
    script,
    command: `${SCRIPT.test(step) ? `npm run ${script}` : step} on GitHub CI`,
    code: EXIT.exec(output)?.[1] ?? '1',
    output: `${url}\n\n${output.split('\n').slice(-TAIL).join('\n')}`,
    tests: entries(src, output),
    retried: false,
  }
}
