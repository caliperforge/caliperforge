import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { approve as approveCard } from '../../cli/batch.ts'
import { eventsOf } from '../../store/events.ts'
import { set } from '../../store/lanes.ts'
import { dropPlan } from '../../store/plans.ts'
import { flag } from '../../store/precedent-findings.ts'
import { profile } from '../../store/profile.ts'
import { lastCi } from '../../store/ready.ts'
import { setEvidence } from '../../store/targets.ts'
import { approve as approvePublish } from '../card.ts'
import { tick } from '../index.ts'
import type { Fired } from '../kind.ts'
import { owed } from '../owed.ts'
import { forkCi, messageOf, push, sent, type Wire } from '../push.ts'
import { resent } from '../resent.ts'
import { get, headSha, put, SELF, srcDir } from '../workspace.ts'
import { GREPTILED, RULED, THEIR_RULE } from './bases.ts'
import { approve, built, CARRIED, internalPlan, ours, plan, PR, runsOn, stub, tip, watched, world, type World } from './world.ts'

const SOURCE = 'https://github.com/acme/widget/pull/3#discussion_r1'
const OURS = { rule: `f (${SOURCE})`, scope: ['src/hello.ts'] }

async function tipped(files: Record<string, string>): Promise<{ git: (args: string[]) => string; made: string }> {
  const w = world('warm', undefined, files)
  flag(w.db, 'acme/widget', 3, [{ finding: 'f', area: 'src/hello.ts', acted_on: 'fixed', source: SOURCE }])
  approve(w.db, w.target)
  for (let at = 0; at < 7; at += 1) {
    if (at === 2) writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "hey"\n')
    await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1))
  }
  expect(plan(w.db, 1).step).toBe(7)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: srcDir(w.root, 1), encoding: 'utf8' }).trim()
  return { git, made: tip(w.root, 1) }
}

test('D1 D2 D3 .greptile/config.json holds both rule sets', async () => {
  const { git, made } = await tipped(GREPTILED)
  expect(JSON.parse(git(['show', `${made}:.greptile/config.json`])) as unknown)
    .toEqual({ strictness: 2, autoReview: [], rules: [THEIR_RULE, OURS] })
  expect(git(['log', '-1', '--format=%s', made])).toBe('.greptile/config.json: review on request only')
  expect(git(['ls-tree', '-r', '--name-only', made, '--', 'greptile.json'])).toBe('')
  expect(git(['diff', '--name-only', 'refs/remotes/upstream/main', 'widget-12-a1'])).toBe('src/hello.ts')
})

test('D4 a .greptile folder with no config.json gets ours alone', async () => {
  const { git, made } = await tipped(RULED)
  expect(JSON.parse(git(['show', `${made}:.greptile/config.json`])) as unknown).toEqual({ autoReview: [], rules: [OURS] })
})

const DAILY = 'name: daily\n\non:\n  schedule:\n    - cron: "0 11 * * *"\n  workflow_dispatch:\n'

test('a ci row on a schedule-only workflow is not owed', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-owed-'))
  const src = join(root, 'tree')
  mkdirSync(join(src, '.github/workflows'), { recursive: true })
  const flows = { 'daily.yml': DAILY, 'push.yml': 'on: push\n', 'pr.yml': 'on: [pull_request, workflow_dispatch]\n',
    'beside.yml': `${DAILY}  push:\n`, 'broken.yml': 'on: [push\n' }
  for (const [name, body] of Object.entries(flows)) writeFileSync(join(src, '.github/workflows', name), body)
  const files = [...Object.keys(flows), 'gone.yml'].map((f) => `.github/workflows/${f}`)
  const rows = files.map((f, at) => `  - id: D${String(at + 1)}\n    status: ci\n    pointer: ${f}:1\n`).join('')
  put(root, 1, 'step-2.handback.md', `built\n\n---\nsummary: s\ndone:\n${rows}---\n`)
  expect(owed(root, 1, src)).toEqual(files.slice(1).map((file) => ({ file, name: file.endsWith('beside.yml') ? 'daily' : file })))
})

test('a held fork branch with no pr goes out squashed over base', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: srcDir(w.root, 1), encoding: 'utf8' }).trim()
  const sends: string[] = []
  const log = watched(sends, w.root, 1)
  const wire: Wire = { ...log, send: (dir, ref) => {
    log.send(dir, ref)
    execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir })
  } }
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 6; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(plan(w.db, 1).step).toBe(6)
  put(w.root, 1, 'fork.branch', 'widget-12-a1-2')
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'split'])
  const held = git(['rev-parse', 'HEAD'])
  git(['push', '-q', 'origin', 'HEAD:refs/heads/widget-12-a1-2'])
  git(['reset', '-q', '--hard', 'HEAD^'])
  writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "hey"\n')
  const before = sends.length
  const { base, tip: made } = sent(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect(base).toBe(get(w.root, 1, 'base.sha').trim())
  expect(git(['rev-list', '--parents', '-1', 'HEAD'])).toBe(`${git(['rev-parse', 'HEAD'])} ${String(base)}`)
  expect(git(['log', '-1', '--format=%B'])).toBe(messageOf(w.root, 1, profile(w.root, 'acme/widget')))
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1-2']).split('\t')[0]).toBe(held)
  expect(sends.slice(before).filter((l) => l.startsWith('send '))).toEqual([`send src ${made}:refs/heads/widget-12-a1-next`])
})

test('a fold over a base.sha that main lacks is sent as it stands', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: srcDir(w.root, 1), encoding: 'utf8' }).trim()
  const wire = watched([], w.root, 1)
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 6; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(plan(w.db, 1).step).toBe(6)
  const old = get(w.root, 1, 'base.sha').trim()
  const main = git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', `${old}^{tree}`, '-p', old, '-m', 'main'])
  put(w.root, 1, 'base.sha', `${main}\n`)
  const message = messageOf(w.root, 1, profile(w.root, 'acme/widget'))
  git(['reset', '-q', '--hard', git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', 'HEAD^{tree}', '-p', main, '-m', message])])
  const folded = git(['rev-parse', 'HEAD'])
  const { base } = sent(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect(git(['rev-parse', 'HEAD'])).toBe(folded)
  expect(git(['rev-parse', 'HEAD^'])).toBe(main)
  expect(base).toBe(main)
  expect(forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)?.spans ?? []).not.toContain('fold')
})

test('an open pull request folds over the fork head, not base.sha', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: srcDir(w.root, 1), encoding: 'utf8' }).trim()
  const as = ['-c', 'user.email=t@t', '-c', 'user.name=t']
  const sends: string[] = []
  const log = watched(sends, w.root, 1)
  let amend = false
  const wire: Wire = { ...log, send: (dir, ref) => {
    log.send(dir, ref)
    execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir })
    if (amend) git([...as, 'commit', '--amend', '-qm', 'fix: rename hello'])
    amend = false
  } }
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 6; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(plan(w.db, 1).step).toBe(6)
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'])
  git([...as, 'commit', '--allow-empty', '-qm', 'opened'])
  const fork = git(['rev-parse', 'HEAD'])
  git(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`])
  setEvidence(w.db, w.target, 'https://github.com/acme/widget/pull/9')
  const message = messageOf(w.root, 1, profile(w.root, 'acme/widget'))
  git(['reset', '-q', '--hard', get(w.root, 1, 'base.sha').trim()])
  writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "fold"\n')
  git([...as, 'commit', '-qam', message])
  const before = sends.length
  amend = true
  const first = forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect(first?.spans).toEqual(['fold'])
  expect(first?.note).toContain(`one commit over caliperforge/widget:${branch}'s head ${fork.slice(0, 12)} with the brief's message`)
  expect([git(['rev-parse', 'HEAD^']), git(['log', '-1', '--format=%B'])]).toEqual([fork, message])
  const head = git(['rev-parse', 'HEAD'])
  expect(forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)?.spans ?? []).not.toContain('fold')
  expect(git(['rev-parse', 'HEAD'])).toBe(head)
  expect(git(['ls-remote', 'origin', `refs/heads/${branch}`]).split('\t')[0]).toBe(fork)
  const pushed = sends.slice(before).filter((l) => l.startsWith('send '))
  expect(pushed.length).toBeGreaterThan(0)
  expect(pushed.filter((l) => !l.endsWith(`:refs/heads/${branch}-next`))).toEqual([])
})

async function round(handback: string): Promise<{ w: ReturnType<typeof world>; git: (args: string[]) => string; fork: string; wire: Wire }> {
  const w = world()
  approve(w.db, w.target)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: srcDir(w.root, 1), encoding: 'utf8' }).trim()
  const log = watched([], w.root, 1)
  const wire: Wire = { ...log, send: (dir, ref) => {
    log.send(dir, ref)
    execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir })
  } }
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 6; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(plan(w.db, 1).step).toBe(6)
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'opened'])
  const fork = git(['rev-parse', 'HEAD'])
  git(['push', '-q', 'origin', `HEAD:refs/heads/${git(['rev-parse', '--abbrev-ref', 'HEAD'])}`])
  setEvidence(w.db, w.target, 'https://github.com/acme/widget/pull/9')
  put(w.root, 1, 'issue.md', `# test(rust): ledger busy-race binding\n${get(w.root, 1, 'issue.md')}`)
  put(w.root, 1, `findings-${fork}.md`, '- G11 rust/src/ledger/mod.rs:1063 <img alt="P2" src="x"> ledger busy-race test asserts the binding is released. More.\n')
  put(w.root, 1, 'step-2.handback.md', handback)
  writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "round"\n')
  return { w, git, fork, wire }
}

test("a round commit is titled from the hand-back's summary", { timeout: 90_000 }, async () => {
  const line = 'ledger busy-race test releases the binding'
  const { w, git, fork, wire } = await round(CARRIED.replace('done:\n', `summary: ${line}\ndone:\n  - id: G11\n    status: done\n    pointer: rust/src/ledger/mod.rs:1063\n`))
  sent(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect([git(['rev-parse', 'HEAD^']), git(['log', '-1', '--format=%B'])]).toEqual([fork, `test(rust): ${line}\n\nGreptile: G11`])
  expect(git(['log', '-1', '--format=%B', fork])).toBe('opened')
  const head = git(['rev-parse', 'HEAD'])
  expect(resent(w.db, w.root, plan(w.db, 1), 'acme/widget', wire).folded).toBeNull()
  expect(git(['rev-parse', 'HEAD'])).toBe(head)
})

test('a round with no done G row commits messageOf, logged once', { timeout: 90_000 }, async () => {
  const { w, git, wire } = await round(CARRIED)
  sent(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  sent(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect(git(['log', '-1', '--format=%B'])).toBe(messageOf(w.root, 1, profile(w.root, 'acme/widget')))
  expect(eventsOf(w.db, 1, 'push.message_fallback')).toEqual([{ actor: 'push', outcome: 'pass', message: 'no done G or R row in step-2.handback.md' }])
})

/** Laps plan `id` until step 6 fires, its wire's `actions` answering `on`: that firing, and each ask. */
async function sixth(w: World, id: number, on: boolean, line?: string): Promise<{ fired: Fired | undefined; asks: [string, boolean][] }> {
  const asks: [string, boolean][] = []
  const log = watched([], w.root, id)
  const wire: Wire = { ...log, actions: (fork, own) => { asks.push([fork, own]); return on }, send: (dir, ref) => {
    log.send(dir, ref)
    execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir })
  } }
  let fired: Fired | undefined
  for (let at = 0; at < 20 && fired === undefined; at += 1) {
    if (at === 3 && line !== undefined) built(w.root, id, line)
    fired = (await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)).find((f) => f.plan === id && f.step === 6)
  }
  return { fired, asks }
}

test('an internal plan is asked whether Actions are enabled', { timeout: 90_000 }, async () => {
  const internalAt = async (on: boolean): ReturnType<typeof sixth> => {
    const w = world()
    dropPlan(w.db, 1)
    ours(w.root)
    internalPlan(w.db, w.root, 2)
    return sixth(w, 2, on, 'export const landed = true')
  }
  const enabled = await internalAt(true)
  expect(enabled.asks).toEqual([[SELF, true]])
  expect(enabled.fired?.spans).not.toContain('fork.actions')
  const disabled = await internalAt(false)
  expect(disabled.asks).toEqual([[SELF, true]])
  expect(disabled.fired).toMatchObject({ outcome: 'needs_ceo', spans: ['fork.actions'],
    note: `${SELF} has Actions disabled: enable them at https://github.com/${SELF}/settings/actions, then cf return 2` })
})

test('an outside plan is asked for its fork\'s workflows', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const { fired, asks } = await sixth(w, 1, false)
  expect(asks).toEqual([['caliperforge/widget', false]])
  expect(fired).toMatchObject({ outcome: 'needs_ceo', spans: ['fork.actions'],
    note: 'caliperforge/widget has Actions off for its workflows: enable them at https://github.com/caliperforge/widget/actions, then cf return 1' })
})

test('an unsigned push onto a live PR head is refused', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const sends: string[] = []
  const wire = watched(sends, w.root, 1)
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 7; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(plan(w.db, 1).step).toBe(7)
  const before = sends.length
  const live = { ...wire, heads: (...[, branch]: [string, string]) => branch === 'widget-12-a1' ? ['https://github.com/acme/widget/pull/375'] : [] }
  expect(push(w.db, w.root, plan(w.db, 1), live)).toMatchObject({ outcome: 'needs_coo', spans: ['pr_head_guard'] })
  expect(push(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'refuse', spans: ['approvals'] })
  expect(sends.slice(before).filter((l) => l.startsWith('send '))).toEqual([])
})

test('a Why line clean() breaks is refused before the squash', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const sends: string[] = []
  const wire = watched(sends, w.root, 1)
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 7; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  expect(push(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'refuse', spans: ['approvals'] })
  const brief = get(w.root, 1, 'issue.md').replace('the ask asks for it.', 'the maintainer asked for #390 on #384.')
  put(w.root, 1, 'issue.md', brief)
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  const head = headSha(srcDir(w.root, 1))
  const before = sends.length
  const refused = push(w.db, w.root, plan(w.db, 1), wire)
  expect(refused).toMatchObject({ outcome: 'refuse', spans: ['commit.message'], to: 1 })
  expect(refused.note).toContain('"the maintainer asked for #390 on #384." goes out as "the maintainer asked for on."')
  expect(get(w.root, 1, 'brief.refused.md')).toBe(brief)
  expect(headSha(srcDir(w.root, 1))).toBe(head)
  expect(sends.slice(before).filter((l) => l.startsWith('send '))).toEqual([])
})

/** The base step 8 opens the pull request on, the ask carrying `line`. */
async function openedOn(line: string | null): Promise<(string | null)[]> {
  const w = world()
  approve(w.db, w.target)
  execFileSync('git', ['branch', 'feat/pqc-signers'], { cwd: join(w.root, 'remotes/acme/widget') })
  if (line !== null) put(w.root, 1, 'ask.md', `${get(w.root, 1, 'ask.md')}\n${line}\n`)
  const bases: (string | null)[] = []
  const wire: Wire = { ...watched([], w.root, 1), open: (...[, , , , onto]) => { bases.push(onto); return PR } }
  for (let at = 0; at < 20 && plan(w.db, 1).step !== 7; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  push(w.db, w.root, plan(w.db, 1), wire)
  approvePublish(w.db, w.root, 1, 'ceo')
  expect(push(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'pass', note: `pushed widget-12-a1 as ${PR}` })
  return bases
}

test('a Base: branch in the ask opens the pull request on it', { timeout: 90_000 }, async () => {
  expect(await openedOn('Base: feat/pqc-signers')).toEqual(['feat/pqc-signers'])
  expect(await openedOn(null)).toEqual([null])
})

async function hiddenAt(value: string, handback = CARRIED): Promise<{ fired: unknown; log: string[]; asked: string[]; verdict: string | undefined }> {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, 2)
  set(w.db, 'ci.private_actions', value, 'ceo', '2027-01-01')
  const log: string[] = []
  const asked: string[] = []
  const listed = runsOn(w.root, 2)
  const wire: Wire = { ...watched(log, w.root, 2, (args) => { log.push(`runs ${args.join(' ')}`); return listed(args) }),
    hidden: (repo) => { asked.push(repo); return true } }
  for (let at = 0; at < 6; at += 1) await tick(w.db, w.root, stub(handback), undefined, undefined, wire)
  const fired = (await tick(w.db, w.root, stub(handback), undefined, undefined, wire))[0]
  return { fired, log, asked, verdict: lastCi(w.db, 2)?.message }
}

test('a private own repo at 0 passes step 6 with no send', async () => {
  const { fired, log, asked, verdict } = await hiddenAt('0')
  expect(fired).toMatchObject({ plan: 2, step: 6, name: 'ready', outcome: 'pass' })
  expect(verdict).toMatch(/is private and ci\.private_actions is 0/)
  expect(log.filter((l) => l.startsWith('send ') || l.startsWith('runs '))).toEqual([])
  expect(asked).toEqual(['caliperforge/caliperforge'])
})

test('a private repo at 0 stands on checks for a ci-owed workflow', async () => {
  const { fired, log, verdict } = await hiddenAt('0', CARRIED.replace(/D2\n {4}status: done\n {4}pointer: \S+/, 'D2\n    status: ci\n    pointer: .github/workflows/ci.yml'))
  expect(fired).toMatchObject({ plan: 2, step: 6, name: 'ready', outcome: 'pass' })
  expect(verdict).toMatch(/is private and ci\.private_actions is 0/)
  expect(log.filter((l) => l.startsWith('send ') || l.startsWith('runs '))).toEqual([])
})

test('a private own repo at 1 sends and waits on its runs', async () => {
  const { fired, log, asked } = await hiddenAt('1')
  expect(fired).toMatchObject({ plan: 2, step: 6, name: 'ready', outcome: 'pass' })
  expect(log).toContain('send src p2-let-an-internal-plan-run')
  expect(log.find((l) => l.startsWith('runs '))).toContain('--repo caliperforge/caliperforge')
  expect(asked).toEqual([])
})
