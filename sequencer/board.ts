import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setting } from '../store/drift.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { hhmm, LANE, zone } from '../store/lanes.ts'
import { lanePipe } from '../store/origins.ts'
import { addPlan, briefed, pipeNamed, planTitle, plansOf } from '../store/plans.ts'
import { hold } from './hold.ts'
import { put } from './workspace.ts'

const STAGES = ['install', 'ours', 'ours-blind', 'solana-fuzz'] as const

/** The line count of each file in a board stage's `out` but the job's own log and exit; null for any other plan. */
export function rows(db: Db, plan: number, out: string): Record<string, number> | null {
  const stage = /^solana board \S+ (\S+)$/.exec(planTitle(db, plan) ?? '')?.[1]
  if (!STAGES.some((s) => s === stage)) return null
  return Object.fromEntries(readdirSync(out, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name !== 'job.log' && f.name !== 'job.exit')
    .map((f) => [f.name, readFileSync(join(out, f.name), 'utf8').split('\n').length - 1]))
}

const MEASURE = '**Measure:** in a clone of `caliperforge/fuzz-rig`, run as one long job in the heavy slot:'

const INSTALL = [
  '**Question:** which Solana v1 targets build at pre and fix, and what first error line each other target fails with.',
  '**Would be wrong if:** a target under `targets/solana/` other than `vault-fixture` is in neither `built.txt` nor `dropped.tsv`, or a `dropped.tsv` row\'s third field is not the clone\'s `git rev-parse HEAD`.',
  '**Done when:** every such target is in `built.txt` or on a `dropped.tsv` row recorded at the clone\'s HEAD.',
  MEASURE,
  '1. `node src/cli.ts solana-install` at pre and fix for every target under `targets/solana/` except `vault-fixture`, skipping any target already listed in `built.txt` and any `dropped.tsv` row whose third tab-separated field is the clone\'s `git rev-parse HEAD`; a row with another commit or no third field is retried.',
  '2. Write each target that built at both to `built.txt`, removing its `dropped.tsv` row, and each that failed either build to `dropped.tsv` as the tab-separated target, first error line and the clone\'s HEAD commit, in place of its earlier row.',
]

const generator = (g: string): string[] => [
  `**Question:** per built Solana v1 target, how many of 3 \`${g}\` repeats end in catch, false_alarm, miss, broken or budget, and what tokens and cost each spent.`,
  `**Would be wrong if:** a target in \`built.txt\` has no \`${g}\` row before the cap, or a row's counts do not sum to 3.`,
  g === 'solana-fuzz'
    ? '**Done when:** one board report covers every built target, or as far as the cap reached.'
    : `**Done when:** every target in \`built.txt\` has its 3 \`${g}\` repeats, or as far as the cap reached.`,
  MEASURE,
  `1. For each target in \`built.txt\` in the output folder, one target at a time in its order: \`node src/cli.ts solana-score --generator ${g} --targets <target> --budget 50000000 --repeats 3\`. Skip any (target, repeat) row for \`${g}\` already in the folder, and any target in \`dropped.tsv\`.`,
  ...g === 'solana-fuzz'
    ? ['2. One board report: per target and generator, catch / false_alarm / miss / broken / budget counts out of 3, tokens and cost, plus the dropped targets with their reasons from `dropped.tsv`.']
    : [],
  '',
  'The board stops at a $1,000 cost cap and reports what it covered; `ours` and `ours-blind` run first, so hitting the cap only cuts `solana-fuzz`.',
]

const ask = (title: string, stage: typeof STAGES[number]): string =>
  [`# ${title}`, '', ...stage === 'install' ? INSTALL : generator(stage), '', '**Output:** ~/cf_work/board/solana', ''].join('\n')

/** Four Solana v1 board research plans per local night from 22:00 while `board.weekly` is on and no earlier board plan is open. */
export function board(db: Db, root: string, now: Date): void {
  const local = new Date(now.getTime() + zone(db) * 60000)
  if (hhmm(db, now) < '22:00' || setting(db, 'board.weekly') !== '1') return
  const day = local.toISOString().slice(0, 10)
  if (plansOf(db, 'research').some((p) => p.title?.startsWith(`solana board ${day} `) === true
    || (p.title?.startsWith('solana board ') === true && p.state !== 'done' && p.state !== 'refused'))) return
  lanePipe(db, LANE.research.pipe)
  const pipe = pipeNamed(db, LANE.research.pipe)
  if (pipe === null) throw new Error(`no ${LANE.research.pipe} pipe`)
  let prev: number | null = null
  for (const stage of STAGES) {
    const title = `solana board ${day} ${stage}`
    const plan = addPlan(db, { pipe_id: pipe.id, target_id: null, template: 'research', state: 'queued', queued_at: now.toISOString(),
      lane: null, seat: LANE.research.seat, origin: null, step: 0 })
    briefed(db, plan, { title, what: null, why: null, ends: null })
    put(root, plan, 'ask.md', ask(title, stage))
    if (prev !== null) hold(db, root, plan, `waits on plan ${String(prev)}`, now, prev)
    logged(db, { plan, kind: 'filed', actor: 'board clock', outcome: 'pass', message: day, pointer: null, run: null })
    prev = plan
  }
}
