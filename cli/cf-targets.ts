import type { Command } from 'commander'
import { adopt, render as renderAdopt } from './adopt.ts'
import { approve as approveCard, batch, landed, refuse as refuseCard, render, renderLanded } from './batch.ts'
import type { Cli } from './cf-lanes.ts'
import { outside } from './gh.ts'
import { measure, render as renderPulse } from './measure.ts'
import { approve as approveTarget, refuseTarget } from './queue.ts'
import { fill as fillRecord, render as renderRecord, renderOpen, still } from './record.ts'
import { render as renderScan, scan } from './scan.ts'
import { approve as approvePublish, refuse as refusePublish } from '../sequencer/card.ts'
import { waive as waiveGreptile, waiveRail } from '../sequencer/waived.ts'
import { HOLDERS, holderOf } from '../store/plans.ts'

const BY = ['--by <holder>', `who signs it: ${HOLDERS.join(' or ')}`] as const

export function registerTargets(cf: Command, { db, out }: Cli): void {
  cf.command('measure').argument('<repo>', 'owner/repo to take the step 0 pulse of').action((repo: string) => {
    out(renderPulse(measure(db(), repo, new Date().toISOString().slice(0, 10))))
  })

  cf.command('record').argument('[repo]', 'owner/repo whose pull requests of ours to record; every open one when left off')
    .action((repo: string | undefined) => {
      const handle = db()
      const found = outside()
      if (repo === undefined) out(renderOpen(fillRecord(handle, null, undefined, found), new Date()))
      else out(renderRecord(repo, fillRecord(handle, repo, undefined, found), still(handle, repo)))
    })

  cf.command('scan').argument('<repo>', 'owner/repo whose open issues to write as ready targets').action((repo: string) => {
    const handle = db()
    fillRecord(handle, repo)
    const { targets, why } = scan(handle, repo, new Date().toISOString().slice(0, 10))
    if (why !== null) {
      process.stderr.write(`cf: ${why}\n`)
      process.exitCode = 1
      return
    }
    for (const id of targets) out(renderScan(handle, id))
  })
}

export function registerApprovals(cf: Command, { root, db, out }: Cli): void {
  const approve = cf.command('approve')

  const refuse = cf.command('refuse')

  approve.command('target').argument('<id>').option('--pipe <name>', 'pipe to file its plan on', 'pr-path').requiredOption(...BY)
    .option('--why <reason>', 'why a refused target goes on; kept as its take')
    .action((id: string, options: { pipe: string; by: string; why?: string }) => {
      const done = approveTarget(db(), root, Number(id), options.pipe, holderOf(options.by), undefined, options.why)
      out(`target ${id} approved\t${done.digest.slice(0, 12)}\tplan ${done.plan === null ? '-' : String(done.plan)}\n`)
    })

  refuse.command('target').argument('<id>').argument('<reason>').requiredOption(...BY)
    .action((id: string, reason: string, options: { by: string }) => {
      const by = holderOf(options.by)
      out(`target ${id} refused\t${refuseTarget(db(), Number(id), reason, by).slice(0, 12)}\n`)
    })

  cf.command('batch').action(() => {
    const handle = db()
    const cards = batch(handle, root)
    if (cards.length === 0) out('nothing awaiting sign-off\n')
    for (const card of cards) out(render(card))
    for (const row of landed(handle)) out(renderLanded(row))
  })

  const waive = cf.command('waive')
  waive.command('greptile').argument('<plan>').requiredOption('--why <text>', 'why this head goes on without a score').requiredOption(...BY)
    .action((plan: string, options: { why: string; by: string }) => {
      const by = holderOf(options.by)
      out(`plan ${plan} greptile waived at ${waiveGreptile(db(), root, Number(plan), by, options.why).slice(0, 12)}\n`)
    })
  waive.command('rail').argument('<plan>').argument('<rail>').requiredOption('--why <text>', 'why this diff goes on past the rail')
    .requiredOption('--evidence <pointer>', 'where the rail is shown wrong').requiredOption(...BY)
    .action((plan: string, rail: string, options: { why: string; evidence: string; by: string }) => {
      out(`plan ${plan} ${rail} waived at ${waiveRail(db(), root, Number(plan), rail, holderOf(options.by), options.why, options.evidence).slice(0, 12)}\n`)
    })

  signoffs(approve, refuse, { root, db, out })
}

function signoffs(approve: Command, refuse: Command, { root, db, out }: Cli): void {
  approve.command('plan').argument('<id>').requiredOption(...BY).action((id: string, options: { by: string }) => {
    const by = holderOf(options.by)
    out(`plan ${id} approved\t${approveCard(db(), root, 'plan', Number(id), by).slice(0, 12)}\n`)
  })
  refuse.command('plan').argument('<id>').argument('<reason>').requiredOption(...BY)
    .action((id: string, reason: string, options: { by: string }) => {
      const by = holderOf(options.by)
      out(`plan ${id} refused\t${refuseCard(db(), root, 'plan', Number(id), reason, by).slice(0, 12)}\n`)
    })

  approve.command('proposal').argument('<id>').requiredOption(...BY).action((id: string, options: { by: string }) => {
    const by = holderOf(options.by)
    out(`proposal ${id} approved\t${approveCard(db(), root, 'proposal', Number(id), by).slice(0, 12)}\n`)
  })
  refuse.command('proposal').argument('<id>').argument('<reason>').requiredOption(...BY)
    .action((id: string, reason: string, options: { by: string }) => {
      const by = holderOf(options.by)
      out(`proposal ${id} refused\t${refuseCard(db(), root, 'proposal', Number(id), reason, by).slice(0, 12)}\n`)
    })

  approve.command('card').argument('<plan>').requiredOption(...BY).action((plan: string, options: { by: string }) => {
    const by = holderOf(options.by)
    out(`card ${plan} approved\t${approvePublish(db(), root, Number(plan), by).slice(0, 12)}\n`)
  })
  refuse.command('card').argument('<plan>').argument('<reason>').requiredOption(...BY)
    .action((plan: string, reason: string, options: { by: string }) => {
      const by = holderOf(options.by)
      out(`card ${plan} refused\t${refusePublish(db(), root, Number(plan), reason, by).slice(0, 12)}\n`)
    })
}

export function registerAdopt(cf: Command, { root, db, out }: Cli): void {
  cf.command('adopt').argument('<ref>', 'an <owner/repo>#<n> pull request of ours that is already open')
    .action((ref: string) => {
      out(renderAdopt(adopt(db(), root, ref, new Date().toISOString().slice(0, 10))))
    })
}
