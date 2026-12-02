import { setting } from '../store/drift.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { hhmm, LANE, zone } from '../store/lanes.ts'
import { lanePipe } from '../store/origins.ts'
import { addPlan, briefed, pipeNamed, plansOf, terminal } from '../store/plans.ts'
import { put } from './workspace.ts'

const ask = (title: string, day: string): string => [
  `# ${title}`,
  '',
  '**Question:** per Solana v1 target and generator, how many of 3 repeats end in catch, false_alarm, miss, broken or budget, and what tokens and cost each spent.',
  '**Would be wrong if:** a built target or a generator that ran before the cap has no row, or a row\'s counts do not sum to 3.',
  '**Done when:** one board report covers every built target, or as far as the cap reached.',
  '**Measure:** in a clone of `caliperforge/fuzz-rig`, run as one long job in the heavy slot:',
  '1. `node src/cli.ts solana-install` at pre and fix for every target under `targets/solana/` except `vault-fixture`. A target that fails either build is dropped and listed with its first error line.',
  '2. `node src/cli.ts solana-score --generator <g> --targets <built list> --budget 50000000 --repeats 3`, run for `ours`, then `ours-blind`, then `solana-fuzz`.',
  '3. One board report: per target and generator, catch / false_alarm / miss / broken / budget counts out of 3, tokens and cost, plus the dropped targets with their reasons.',
  '',
  'The board stops at a $1,000 cost cap and reports what it covered; `ours` and `ours-blind` run first, so hitting the cap only cuts `solana-fuzz`.',
  '',
  `**Output:** ~/cf_work/board/${day}`,
  '',
].join('\n')

/** One Solana v1 board research plan per local Sunday from 22:00 while `board.weekly` is on and no earlier board plan is open. */
export function board(db: Db, root: string, now: Date): void {
  const local = new Date(now.getTime() + zone(db) * 60000)
  if (local.getUTCDay() !== 0 || hhmm(db, now) < '22:00' || setting(db, 'board.weekly') !== '1') return
  const day = local.toISOString().slice(0, 10)
  const title = `solana board ${day}`
  const ended = terminal(db)
  if (plansOf(db, 'research').some((p) => p.title === title || (p.title?.startsWith('solana board ') === true && !ended.includes(p.id)))) return
  lanePipe(db, LANE.research.pipe)
  const pipe = pipeNamed(db, LANE.research.pipe)
  if (pipe === null) throw new Error(`no ${LANE.research.pipe} pipe`)
  const plan = addPlan(db, { pipe_id: pipe.id, target_id: null, template: 'research', state: 'queued', queued_at: now.toISOString(),
    lane: null, seat: LANE.research.seat, origin: null, step: 0 })
  briefed(db, plan, { title, what: null, why: null, ends: null })
  put(root, plan, 'ask.md', ask(title, day))
  logged(db, { plan, kind: 'filed', actor: 'board clock', outcome: 'pass', message: day, pointer: null, run: null })
}
