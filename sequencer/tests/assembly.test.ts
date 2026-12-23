import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test } from 'vitest'
import { approve as approveCard } from '../../cli/batch.ts'
import type { Pr } from '../../cli/gh.ts'
import { audit } from '../../rails/completion-audit/index.ts'
import { record as recordVerdict } from '../../rails/record.ts'
import { load } from '../../runner/rules.ts'
import { decide, digestOf, gates } from '../../store/approvals.ts'
import { deliverablesOf, newest, pushedRow } from '../../store/deliverables.ts'
import { filesOf, listed } from '../../store/files.ts'
import { width } from '../../store/lanes.ts'
import { addPart, partAt, partsOf } from '../../store/parts.ts'
import { eventsOf } from '../../store/events.ts'
import { end, planRows, type PlanRow, putPlan, requeue, resume, rewind, stampHead } from '../../store/plans.ts'
import { record, type SignalRow } from '../../store/signals.ts'
import { verdictRows } from '../../store/verdict.ts'
import { approve as approvePublish } from '../card.ts'
import { tick } from '../index.ts'
import { headed } from '../guard.ts'
import { kernelPlan, onto } from '../home.ts'
import type { Fired } from '../kind.ts'
import { prBody } from '../pr.ts'
import { land, type Wire } from '../push.ts'
import { repoOf } from '../ready.ts'
import { started } from '../signals.ts'
import { following } from '../split.ts'
import { CARRY, checkout, cloned, diffOf, doneIds, fetchMain, FORK, get, maybe, PR_HEAD, put, SELF, srcDir } from '../workspace.ts'
import { built, CARRIED, plan, PR, REFUSE, stub, tip, watched, world, type World } from './world.ts'

const ID = 2

const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

interface Assembly { w: World; fork: string; upstream: string }

function part(w: World, id: number, n: number, state: PlanRow['state'] = 'queued', target: number | null = 1): void {
  const url = `https://github.com/${SELF}/issues/${String(899 + id)}`
  putPlan(w.db, { id, pipe_id: 1, target_id: target, template: 'pr_path', state, queued_at: '2026-09-18T00:00:00.000Z', step: 0, retries: 0,
    lane: 'machine', seat: 'typescript_specialist', origin: url })
  addPart(w.db, { parent: 1, n, url, title: 'part', body: '', plan: id })
  put(w.root, id, 'ask.md', '# hello part\n\n- **D1** add `hello()` in `src/hello.ts`\n')
}

function assembling(ci = false, target: number | null = 1, template?: string): Assembly {
  const w = world()
  end(w.db, 1, 'done')
  part(w, ID, 0, 'queued', target)
  const fork = join(w.root, 'remotes', FORK, 'widget')
  git(fork, ['checkout', '-q', '-b', 'asm/1'])
  writeFileSync(join(fork, 'src/asm.ts'), 'export const asm = 1\n')
  if (ci) {
    mkdirSync(join(fork, '.github/workflows'), { recursive: true })
    writeFileSync(join(fork, '.github/workflows/ci.yml'), 'name: CI\non: push\njobs: {}\n')
  }
  if (template !== undefined) {
    mkdirSync(join(fork, '.github'), { recursive: true })
    writeFileSync(join(fork, '.github/pull_request_template.md'), template)
  }
  git(fork, ['add', '-A'])
  git(fork, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'asm'])
  git(fork, ['checkout', '-q', 'main'])
  return { w, fork, upstream: join(w.root, 'remotes/acme/widget') }
}

/** The watched log with a real push, so a landing moves the fork's branch. */
function pushing(log: string[], a: Assembly, id = ID): Wire {
  return { ...watched(log, a.w.root, id), send: (dir, branch) => {
    log.push(`send ${basename(dir)} ${branch}`)
    git(dir, ['push', '-q', 'origin', branch])
  } }
}

async function laps(a: Assembly, n: number, wire: Wire, review?: string): Promise<void> {
  for (let at = 0; at < n; at += 1) await tick(a.w.db, a.w.root, stub(CARRIED, 0, review), undefined, undefined, wire)
}

test('D1 D4 a part lands on fork asm/1, nothing upstream, no PR', async () => {
  const a = assembling()
  const log: string[] = []
  const wire = pushing(log, a)
  const tip = git(a.fork, ['rev-parse', 'asm/1'])
  const main = git(a.upstream, ['rev-parse', 'main'])

  await laps(a, 3, wire)
  expect(get(a.w.root, ID, 'base.sha').trim()).toBe(tip)
  built(a.w.root, ID, 'export const landed = true')
  await laps(a, 4, wire)
  expect(plan(a.w.db, ID).step).toBe(7)

  await laps(a, 2, wire)
  const head = git(srcDir(a.w.root, ID), ['rev-parse', 'HEAD'])
  expect(plan(a.w.db, ID).state).toBe('done')
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(head)
  expect(git(a.fork, ['rev-parse', 'main'])).toBe(main)
  expect(git(a.upstream, ['rev-parse', 'main'])).toBe(main)
  expect(git(a.upstream, ['branch', '--list', 'asm/1'])).toBe('')
  expect(log).toEqual(['send src main:refs/heads/asm/1', `close ${SELF}#901 ${head.slice(0, 7)}`])
  expect(newest(a.w.db, ID)).toMatchObject({ evidence: `https://github.com/${FORK}/widget/commit/${head}` })
})

test('D3 cf.base fetches MAIN from the fork, else upstream main', async () => {
  const a = assembling()
  await laps(a, 2, watched([], a.w.root, ID))
  const src = srcDir(a.w.root, ID)
  expect(git(src, ['config', 'cf.base'])).toBe('asm/1')
  expect(fetchMain(src)).toBe(git(a.fork, ['rev-parse', 'asm/1']))

  const plain = checkout(a.w.root, 1, 'acme/widget', 'widget-12-a1')
  expect(() => git(plain.dir, ['config', 'cf.base'])).toThrow()
  expect(fetchMain(plain.dir)).toBe(git(a.upstream, ['rev-parse', 'main']))
})

/** Fork branch widget-12-a1: one commit past asm/1, returned. */
function branched(a: Assembly): string {
  git(a.fork, ['checkout', '-q', '-b', 'widget-12-a1', 'asm/1'])
  writeFileSync(join(a.fork, 'src/one.ts'), 'export const one = 1\n')
  git(a.fork, ['add', '-A'])
  git(a.fork, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'one'])
  const sha = git(a.fork, ['rev-parse', 'HEAD'])
  git(a.fork, ['checkout', '-q', 'main'])
  return sha
}

/** A part of part 2 whose ask's `Base:` line names a commit on a fork branch other than asm/1. */
function pinning(a: Assembly, base: (sha: string) => string): string {
  const sha = branched(a)
  const url = `https://github.com/${SELF}/issues/902`
  putPlan(a.w.db, { id: 3, pipe_id: 1, target_id: 1, template: 'pr_path', state: 'queued', queued_at: '2026-09-18T00:00:00.000Z', step: 0, retries: 0,
    lane: 'machine', seat: 'typescript_specialist', origin: url })
  addPart(a.w.db, { parent: ID, n: 0, url, title: 'part', body: '', plan: 3 })
  put(a.w.root, 3, 'ask.md', `# part of a part\n\nBase: ${base(sha)}\n`)
  return sha
}

test('a Base: sha in the ask is the cut, on the asm branch', () => {
  const a = assembling()
  const sha = pinning(a, (s) => `${s.slice(0, 7)} (widget-12-a1)`)
  const out = checkout(a.w.root, 3, 'acme/widget', 'p3-x', 'asm/1')
  expect(out.base).toBe(sha)
  expect(get(a.w.root, 3, 'base.sha').trim()).toBe(sha)
  expect(git(out.dir, ['rev-parse', 'HEAD'])).toBe(sha)
  expect(existsSync(join(out.dir, 'src/one.ts'))).toBe(true)
  expect(git(out.dir, ['config', 'cf.base'])).toBe('asm/1')
  expect(onto(a.w.db, a.w.root, plan(a.w.db, 3))).toBe('asm/1')
  put(a.w.root, 3, 'ask.md', `# part of a part\n\nBase: ${sha}\n`)
  expect(onto(a.w.db, a.w.root, plan(a.w.db, 3))).toBe('asm/1')
})

test('a Base: branch at sha in a part\'s ask is its cut and branch', () => {
  const a = assembling()
  const sha = pinning(a, (s) => `widget-12-a1 at ${s}`)
  const from = onto(a.w.db, a.w.root, plan(a.w.db, 3))
  expect(from).toBe('asm/1')
  const out = checkout(a.w.root, 3, 'acme/widget', 'p3-x', from)
  expect(git(out.dir, ['rev-parse', 'HEAD'])).toBe(sha)
  expect(get(a.w.root, 3, 'base.sha').trim()).toBe(sha)
  expect(git(out.dir, ['config', 'cf.base'])).toBe('asm/1')
})

/** Part 2 with its ask naming `Base: widget-12-a1 at <sha>`, or the bare branch, built and at its landing. */
async function based(a: Assembly, wire: Wire, at = true): Promise<string> {
  const sha = branched(a)
  put(a.w.root, ID, 'ask.md', `${get(a.w.root, ID, 'ask.md')}\nBase: widget-12-a1${at ? ` at ${sha}` : ''}\n`)
  await laps(a, 3, wire)
  built(a.w.root, ID, 'export const landed = true')
  await laps(a, 4, wire)
  expect(plan(a.w.db, ID).step).toBe(7)
  return sha
}

test('a part naming a Base: branch, at sha or bare, lands on asm/1', async () => {
  for (const at of [true, false]) {
    const a = assembling()
    const log: string[] = []
    const wire = pushing(log, a)
    const cut = git(a.fork, ['rev-parse', 'asm/1'])
    const sha = await based(a, wire, at)
    const src = srcDir(a.w.root, ID)
    expect(get(a.w.root, ID, 'base.sha').trim()).toBe(at ? sha : cut)
    expect(git(src, ['config', 'cf.base'])).toBe('asm/1')

    await laps(a, 2, wire)
    const head = git(src, ['rev-parse', 'HEAD'])
    expect(plan(a.w.db, ID).state).toBe('done')
    expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(head)
    expect(git(a.fork, ['rev-parse', 'widget-12-a1'])).toBe(sha)
    expect(log).toEqual(['send src main:refs/heads/asm/1', `close ${SELF}#901 ${head.slice(0, 7)}`])
  }
})

test('a pinned part\'s send leaving asm/1 unmoved is base:unmoved', async () => {
  const a = assembling()
  const sent: string[] = []
  await based(a, watched(sent, a.w.root, ID))
  const tip = git(a.fork, ['rev-parse', 'asm/1'])
  const at = (dir: string, ref: string): string => git(dir, ['ls-remote', 'origin', ref]).split('\t')[0] ?? ''

  expect(land(a.w.db, a.w.root, plan(a.w.db, ID), 1, { ...watched(sent, a.w.root, ID), at })).toMatchObject({ outcome: 'needs_ceo', spans: ['base:unmoved'],
    note: expect.stringMatching(/^asm\/1 reads /) as unknown })
  expect(sent.filter((s) => s.startsWith('close'))).toEqual([])
  expect(deliverablesOf(a.w.db, ID).filter((d) => d.state === 'pushed')).toEqual([])
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(tip)
})

/** Part 2 with no target of its own, its ask naming `Base: widget-12-a1` (on fork and upstream), checked out from `from` and built. */
function untargeted(a: Assembly, from: string): string {
  const sha = branched(a)
  git(a.fork, ['push', '-q', a.upstream, 'widget-12-a1'])
  put(a.w.root, ID, 'ask.md', `${get(a.w.root, ID, 'ask.md')}\nBase: widget-12-a1\n`)
  checkout(a.w.root, ID, 'acme/widget', 'p2-x', from)
  built(a.w.root, ID, 'export const landed = true')
  return sha
}

test('an untargeted part lands on asm/1 despite a Base: line', () => {
  const a = assembling(false, null)
  const log: string[] = []
  const sha = untargeted(a, 'asm/1')
  expect(onto(a.w.db, a.w.root, plan(a.w.db, ID))).toBe('asm/1')

  expect(land(a.w.db, a.w.root, plan(a.w.db, ID), 1, pushing(log, a))).toMatchObject({ outcome: 'pass' })
  const head = git(srcDir(a.w.root, ID), ['rev-parse', 'HEAD'])
  expect(log).toEqual(['send src main:refs/heads/asm/1', `close ${SELF}#901 ${head.slice(0, 7)}`])
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(head)
  expect(git(a.fork, ['rev-parse', 'widget-12-a1'])).toBe(sha)
})

test('a part cut from its ask\'s Base branch is refused base:branch', () => {
  const a = assembling(false, null)
  const log: string[] = []
  const tip = git(a.fork, ['rev-parse', 'asm/1'])
  untargeted(a, 'widget-12-a1')

  expect(land(a.w.db, a.w.root, plan(a.w.db, ID), 1, pushing(log, a))).toMatchObject({ outcome: 'refuse', spans: ['base:branch'] })
  expect(log).toEqual([])
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(tip)
  expect(deliverablesOf(a.w.db, ID).filter((d) => d.state === 'pushed')).toEqual([])
})

test('an untargeted part is cloned from the target\'s fork', async () => {
  const a = assembling(false, null)
  await laps(a, 2, watched([], a.w.root, ID))
  const src = srcDir(a.w.root, ID)
  expect(git(src, ['config', 'cf.base'])).toBe('asm/1')
  expect(git(src, ['remote', 'get-url', 'origin'])).toMatch(/caliperforge\/widget$/)
})

test('a Base: sha no remote holds fails the checkout', () => {
  const a = assembling()
  pinning(a, () => 'deadbeef1')
  expect(() => checkout(a.w.root, 3, 'acme/widget', 'p3-x', 'asm/1')).toThrow()
  expect(maybe(a.w.root, 3, 'base.sha')).toBeNull()
})

test('a Base: branch at a sha no remote holds fails the checkout', () => {
  const a = assembling()
  pinning(a, () => 'widget-12-a1 at deadbeef1')
  expect(() => checkout(a.w.root, 3, 'acme/widget', 'p3-x', onto(a.w.db, a.w.root, plan(a.w.db, 3)))).toThrow()
  expect(maybe(a.w.root, 3, 'base.sha')).toBeNull()
})

/** Upstream feat-x one commit past main, without asm/1's commit, and parent 1's ask naming it as its base; its head. */
function founding(a: Assembly): string {
  git(a.upstream, ['checkout', '-q', '-b', 'feat-x', 'main'])
  writeFileSync(join(a.upstream, 'src/feat.ts'), 'export const feat = 1\n')
  git(a.upstream, ['add', '-A'])
  git(a.upstream, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'feat'])
  git(a.upstream, ['checkout', '-q', 'main'])
  put(a.w.root, 1, 'ask.md', `${get(a.w.root, 1, 'ask.md')}\nBase: feat-x\n`)
  return git(a.upstream, ['rev-parse', 'feat-x'])
}

test('a part is cut at its parent\'s Base: branch, moving asm/1', async () => {
  const a = assembling()
  const sha = founding(a)
  const log: string[] = []
  await laps(a, 2, pushing(log, a))
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(sha)
  expect(git(srcDir(a.w.root, ID), ['rev-parse', 'HEAD'])).toBe(sha)
  expect(get(a.w.root, ID, 'base.sha').trim()).toBe(sha)
  expect(get(a.w.root, 1, 'base.sha').trim()).toBe(sha)
  expect(log).toEqual([`send src +${sha}:refs/heads/asm/1`])
})

test('a part cloned at the old asm/1 is cut again, diff carried', async () => {
  const a = assembling()
  const wire = pushing([], a)
  await laps(a, 3, wire)
  built(a.w.root, ID, 'export const landed = true')
  const sha = founding(a)
  rewind(a.w.db, ID, 4)
  await laps(a, 1, wire)
  expect(plan(a.w.db, ID)).toMatchObject({ step: 2, state: 'running' })
  expect(get(a.w.root, ID, CARRY)).toContain('+export const landed = true')
  expect(git(srcDir(a.w.root, ID), ['rev-parse', 'HEAD'])).toBe(sha)
  expect(eventsOf(a.w.db, ID, 'base_recut').at(-1)?.message).toBe(`cut again from asm/1: moved to its parent's base ${sha}`)
})

test('sibling parts at the old asm/1 are both cut again, one send', async () => {
  const a = assembling()
  part(a.w, 3, 1)
  width(a.w.db, 1, 2)
  const log: string[] = []
  const wire = pushing(log, a)
  await laps(a, 2, wire)
  const old = git(a.fork, ['rev-parse', 'asm/1'])
  for (const id of [ID, 3]) expect(git(srcDir(a.w.root, id), ['rev-parse', 'HEAD'])).toBe(old)
  const sha = founding(a)
  for (const id of [ID, 3]) rewind(a.w.db, id, 1)
  await laps(a, 1, wire)
  for (const id of [ID, 3]) expect(git(srcDir(a.w.root, id), ['rev-parse', 'HEAD'])).toBe(sha)
  expect(log.filter((l) => l.includes('+'))).toEqual([`send src +${sha}:refs/heads/asm/1`])
})

test('asm/1 stays once a part landed or while it holds the base', async () => {
  for (const held of [false, true]) {
    const a = assembling()
    const sha = founding(a)
    if (held) {
      git(a.fork, ['fetch', '-q', a.upstream, 'feat-x'])
      git(a.fork, ['branch', '-f', 'asm/1', sha])
    } else {
      part(a.w, 3, 1)
      load(a.w.db, a.w.root)
      pushedRow(a.w.db, { plan: 3, step: 6, seat: 'typescript_specialist', diff_digest: '0'.repeat(64),
        evidence: `https://github.com/${FORK}/widget/commit/${git(a.fork, ['rev-parse', 'asm/1'])}` }, gates(a.w.db, 3, '0'.repeat(64)))
      end(a.w.db, 3, 'done')
    }
    const tip = git(a.fork, ['rev-parse', 'asm/1'])
    const log: string[] = []
    await laps(a, 2, pushing(log, a))
    expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(tip)
    expect(git(srcDir(a.w.root, ID), ['rev-parse', 'HEAD'])).toBe(tip)
    expect(log.filter((l) => l.includes('+'))).toEqual([])
  }
})

test('D2 a refused part rebuilds; sibling and asm/1 untouched', async () => {
  const a = assembling()
  part(a.w, 3, 1, 'blocked_on_ceo')
  const sibling = planRows(a.w.db).find((r) => r.id === 3)
  const tip = git(a.fork, ['rev-parse', 'asm/1'])
  const wire = pushing([], a)

  await laps(a, 3, wire)
  built(a.w.root, ID, 'export const landed = true')
  await laps(a, 2, wire, REFUSE)
  expect(plan(a.w.db, ID).step).toBe(2)
  expect(planRows(a.w.db).find((r) => r.id === 3)).toEqual(sibling)
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(tip)
})

/** The part landed on asm/1, and the parent holding the `base.sha` its brief was written against. */
async function landed(ci = false, asm = false, template?: string): Promise<Assembly> {
  const a = assembling(ci, 1, template)
  put(a.w.root, 1, 'base.sha', `${git(a.upstream, ['rev-parse', 'main'])}\n`)
  const wire = pushing([], a)
  await laps(a, 3, wire)
  if (asm) listed(a.w.db, ID, 'src/asm.ts')
  built(a.w.root, ID, 'export const landed = true')
  await laps(a, 5, wire)
  return a
}

test('D1 the parent goes to senior with its parts, cases and files', async () => {
  const a = await landed()
  expect(plan(a.w.db, 1)).toMatchObject({ step: 5, state: expect.stringMatching(/^(queued|running)$/) as unknown, retries: 0 })
  const issue = get(a.w.root, 1, 'issue.md')
  expect(issue).toBe(['# hello', '', '- **D1** add `hello()` in `src/hello.ts`', '',
    '**What:** add `hello()`.', '**Why:** the ask asks for it.', '', '## Parts, joined on asm/1', '',
    '- part', '', '## Cases', '', '- D1 every part\'s cases hold together on asm/1',
    '- D2 a gap between parts is refused: a case no part answers, a name one part adds and no part uses, a change two parts make twice', '',
    '## Files', '', '- src/hello.ts', ''].join('\n'))
  expect(filesOf(a.w.db, 1)).toEqual(filesOf(a.w.db, ID))
  expect(audit(get(a.w.root, 1, 'step-2.handback.md'), doneIds(issue))).toMatchObject({ outcome: 'pass' })
})

test('parts sharing a What line give the parent one', () => {
  const a = assembling()
  part(a.w, 3, 1)
  load(a.w.db, a.w.root)
  const digest = '0'.repeat(64)
  for (const id of [ID, 3]) {
    put(a.w.root, id, 'issue.md', `# part\n\n**What:** add \`hello()\`.\n**Why:** plan ${String(id)} needs it.\n`)
    pushedRow(a.w.db, { plan: id, step: 6, seat: 'typescript_specialist', diff_digest: digest, evidence: PR }, gates(a.w.db, id, digest))
    end(a.w.db, id, 'done')
  }
  following(a.w.db, a.w.root, plan(a.w.db, 3), 'a'.repeat(40), watched([], a.w.root, 3))
  expect(get(a.w.root, 1, 'issue.md')).toContain('\n\n**What:** add `hello()`.\n**Why:** plan 2 needs it. plan 3 needs it.\n\n## Parts')
})

test('an assembled parent under a What and why template is ready', async () => {
  const a = await landed(false, false, '## Linked issue\n\nFixes #<!-- an accepted issue -->\n\n## What and why\n\n<!-- what changes and why -->\n')
  await laps(a, 4, watched([], a.w.root, 1))
  expect(plan(a.w.db, 1).step).toBe(7)
  expect(verdict(a, 'ready')).toBe('pass')
  expect(prBody(12, a.w.root, 1)).toContain('## What and why\n\nthe ask asks for it.\n\nadd `hello()`.')
})

/** The parent at its PR card, rewound by hand to step 3 for one lap. */
async function rewound(asm: boolean): Promise<{ a: Assembly; fired: Fired[] }> {
  const a = await landed(false, asm)
  const wire = watched([], a.w.root, 1)
  await laps(a, 4, wire)
  expect(plan(a.w.db, 1).step).toBe(7)
  rewind(a.w.db, 1, 3)
  return { a, fired: await tick(a.w.db, a.w.root, stub(CARRIED), undefined, undefined, wire) }
}

const verdict = (a: Assembly, rail: string): string | undefined =>
  verdictRows(a.w.db, 1).findLast((v) => v.rail_id === rail)?.outcome

test('D2 a rewound parent passes audit and authority', async () => {
  const { a } = await rewound(true)
  expect(verdict(a, 'completion-audit')).toBe('pass')
  expect(verdict(a, 'authority')).toBe('pass')
})

test('a parent whose asm lacks a part\'s landing sends it back', async () => {
  const a = await landed()
  const wire = watched([], a.w.root, 1)
  await laps(a, 4, wire)
  const src = srcDir(a.w.root, 1), cut = get(a.w.root, ID, 'base.sha').trim()
  git(src, ['reset', '-q', '--hard', cut])
  git(src, ['update-ref', 'refs/remotes/origin/asm/1', cut])
  git(a.fork, ['branch', '-f', 'asm/1', cut])
  rewind(a.w.db, 1, 3)
  const fired = await tick(a.w.db, a.w.root, stub(CARRIED), undefined, undefined, wire)
  expect(fired).toContainEqual(expect.objectContaining({ plan: 1, step: 3, outcome: 'needs_ceo', spans: ['base:unassembled', 'plan 2'] }))
  expect(verdict(a, 'completion-audit')).toBeUndefined()
  expect(newest(a.w.db, ID)?.state).toBe('approved')
  expect(plan(a.w.db, ID)).toMatchObject({ step: 3, retries: 0 })
})

test('a parent lagging the fork\'s asm takes it at step 3', async () => {
  const a = await landed(false, true)
  const wire = watched([], a.w.root, 1)
  await laps(a, 4, wire)
  const src = srcDir(a.w.root, 1), cut = get(a.w.root, ID, 'base.sha').trim()
  git(src, ['reset', '-q', '--hard', cut])
  git(src, ['update-ref', 'refs/remotes/origin/asm/1', cut])
  rewind(a.w.db, 1, 3)
  const fired = await tick(a.w.db, a.w.root, stub(CARRIED), undefined, undefined, wire)
  expect(fired.flatMap((f) => f.spans)).not.toContain('base:unassembled')
  expect(git(src, ['rev-parse', 'HEAD^{tree}'])).toBe(git(a.fork, ['rev-parse', 'asm/1^{tree}']))
  expect(verdict(a, 'completion-audit')).toBe('pass')
})

test('a part whose asm lacks a landed sibling stops before a step', async () => {
  const a = assembling()
  part(a.w, 3, 1, 'blocked_on_ceo')
  const old = git(a.fork, ['rev-parse', 'asm/1'])
  const wire = pushing([], a)
  await laps(a, 3, wire)
  built(a.w.root, ID, 'export const landed = true')
  await laps(a, 5, wire)
  expect(newest(a.w.db, ID)?.state).toBe('pushed')
  git(a.fork, ['branch', '-f', 'asm/1', old])
  requeue(a.w.db, 3, 0)
  const fired: Fired[] = []
  for (let at = 0; at < 3 && !fired.some((f) => f.plan === 3 && f.step === 1); at += 1)
    fired.push(...await tick(a.w.db, a.w.root, stub(CARRIED), undefined, undefined, pushing([], a, 3)))
  expect(fired).toContainEqual(expect.objectContaining({ plan: 3, step: 1, outcome: 'needs_ceo', spans: ['base:unassembled', 'plan 2'] }))
  expect(newest(a.w.db, ID)?.state).toBe('approved')
  expect(plan(a.w.db, ID)).toMatchObject({ step: 3, retries: 0 })
})

test('D3 a rewound parent touching a path no part lists is refused', async () => {
  const { a, fired } = await rewound(false)
  expect(verdict(a, 'authority')).toBe('refuse')
  expect(fired).toContainEqual(expect.objectContaining({ plan: 1, step: 3, outcome: 'refuse', spans: ['src/asm.ts:1 authority.write_paths'] }))
})

test('D2 D3 the parent reviews asm/1, opens one PR once approved', async () => {
  const a = await landed()
  const log: string[] = []
  const wire = watched(log, a.w.root, 1)
  await laps(a, 4, wire)
  expect(git(srcDir(a.w.root, 1), ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('asm/1')
  expect(diffOf(a.w.root, 1)).toContain('src/asm.ts')
  expect(plan(a.w.db, 1)).toMatchObject({ step: 7, wait_reason: 'ceo_batch' })
  expect(log.filter((l) => l.startsWith('open '))).toEqual([])

  approveCard(a.w.db, a.w.root, 'plan', 1, 'ceo')
  await laps(a, 2, wire)
  expect(maybe(a.w.root, 1, 'maintainer.md')).toContain('\nflag\ttitle\t"hello" is #12\'s title\n')
  expect(log.filter((l) => l.startsWith('open '))).toEqual([])
  approvePublish(a.w.db, a.w.root, 1, 'ceo')
  await laps(a, 1, wire)
  expect(log.filter((l) => l.startsWith('open '))).toEqual(['open acme/widget caliperforge:asm/1-2'])
})

const ciGreen = (a: Assembly, id: number): string | undefined =>
  verdictRows(a.w.db, id).findLast((v) => v.rail_id === 'ci-green')?.outcome

test('D1 a part under a workflow sends only its landing', async () => {
  const a = assembling(true)
  const log: string[] = []
  const wire = pushing(log, a)
  await laps(a, 3, wire)
  built(a.w.root, ID, 'export const landed = true')
  await laps(a, 4, wire)
  expect(plan(a.w.db, ID).step).toBe(7)
  expect(ciGreen(a, ID)).toBe('pass')

  await laps(a, 2, wire)
  const head = git(srcDir(a.w.root, ID), ['rev-parse', 'HEAD'])
  expect(log).toEqual(['send src main:refs/heads/asm/1', `close ${SELF}#901 ${head.slice(0, 7)}`])
})

test('D3 the parent still sends asm/1-next and judges its runs', async () => {
  const a = await landed(true)
  const log: string[] = []
  await laps(a, 4, watched(log, a.w.root, 1))
  expect(plan(a.w.db, 1).step).toBe(7)
  expect(log).toContain(`send src ${tip(a.w.root, 1)}:refs/heads/asm/1-next`)
  expect(ciGreen(a, 1)).toBe('pass')
})

test('D1 D2 a re-cut parent passes ready on its own rails', async () => {
  const a = await landed(false, true)
  recordVerdict(a.w.db, join(a.w.root, 'rails/authority'), ID, { outcome: 'refuse', subject_digest: '0'.repeat(64), spans: [],
    origin_kind: 'rail', origin_ref: 'authority', message: '', defect_class: 'authority' }, 0)
  const wire = watched([], a.w.root, 1)
  await laps(a, 3, wire)
  expect(plan(a.w.db, 1)).toMatchObject({ step: 6, state: 'blocked_on_ceo' })
  expect(newest(a.w.db, 1)).toMatchObject({ tests_pass: 0 })
  expect(eventsOf(a.w.db, 1, 'ready').at(-1)?.message).toMatch(/^ready_proof: waits on the rails \(tests_pass\)/)

  built(a.w.root, 1, 'export const recut = true')
  resume(a.w.db, 1)
  await laps(a, 6, wire)
  expect(eventsOf(a.w.db, 1, 'ready').some((e) => e.message.endsWith('back to the rails'))).toBe(true)
  expect(plan(a.w.db, 1)).toMatchObject({ step: 7, wait_reason: 'ceo_batch' })
  expect(verdict(a, 'authority')).toBe('pass')
  expect(verdict(a, 'ready')).toBe('pass')
  expect(newest(a.w.db, 1)).toMatchObject({ tests_pass: 1, diff_digest: digestOf(diffOf(a.w.root, 1)) })
})

/** The parent done, its pull request from asm/1 open. */
function opened(a: Assembly): void {
  const digest = '0'.repeat(64)
  const approval = decide(a.w.db, 'plan', 1, digest, null)
  pushedRow(a.w.db, { plan: 1, step: 8, seat: 'typescript_specialist', diff_digest: digest, evidence: PR }, approval)
  stampHead(a.w.db, 1, digest)
  requeue(a.w.db, 1, 9)
  end(a.w.db, 1, 'done')
}

function said(a: Assembly, kind: 'review' | 'comment', state: string | null): SignalRow {
  const row = record(a.w.db, { repo: 'acme/widget', pr: 7, kind, author: 'maintainer', at: new Date().toISOString(),
    external_id: `${kind}-${String(state)}`, score: null, plan: 1, body: 'rename expires to expiry', state })
  if (row === null) throw new Error('recorded twice')
  return row
}

/** The fix part's issue is its own number, apart from part 1's. */
function filing(log: string[], a: Assembly, id = ID): Wire {
  return { ...pushing(log, a, id), file: (repo, title) => {
    log.push(`file ${repo} ${title}`)
    return `https://github.com/${repo}/issues/950`
  } }
}

const quiet = (): Pr => ({ number: 7, url: PR, state: 'OPEN', mergedAt: null, mergedBy: null, reviewDecision: null,
  comments: [], reviews: [], statusCheckRollup: [] })

test('D1 D2 a change request files p1b queued, parent untouched', async () => {
  const a = await landed()
  opened(a)
  const parent = plan(a.w.db, 1)
  const log: string[] = []
  const fix = started(a.w.db, said(a, 'review', 'CHANGES_REQUESTED'), a.w.root, filing(log, a))
  const id = Number(fix?.plan)
  expect(fix).toMatchObject({ template: 'pr_path', step: 0 })
  expect(log).toEqual([`file ${SELF} p1b: address maintainer's review on acme/widget#7`])
  expect(partAt(a.w.db, 1, 1)).toMatchObject({ n: 1, after: null, plan: id })
  expect(plan(a.w.db, id)).toMatchObject({ step: 0, state: 'queued' })
  expect(get(a.w.root, id, 'ask.md')).toContain('rename expires to expiry')
  expect(plan(a.w.db, 1)).toEqual(parent)
  expect(maybe(a.w.root, 1, 'refusal.md')).toBeNull()
})

test('D3 the fix lands on asm/1 alone, parent at senior, PR kept', async () => {
  const a = await landed()
  opened(a)
  const log: string[] = []
  const id = Number(started(a.w.db, said(a, 'review', 'CHANGES_REQUESTED'), a.w.root, filing(log, a))?.plan)
  const wire = filing(log, a, id)
  const main = git(a.upstream, ['rev-parse', 'main'])
  const branches = git(a.upstream, ['branch', '--list'])
  const lap = (): Promise<unknown> => tick(a.w.db, a.w.root, stub(CARRIED), undefined, quiet, wire)

  for (let at = 0; at < 3; at += 1) await lap()
  built(a.w.root, id, 'export const fixed = true')
  for (let at = 0; at < 8 && plan(a.w.db, 1).step !== 5; at += 1) await lap()
  expect(plan(a.w.db, 1).step).toBe(5)
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(git(srcDir(a.w.root, id), ['rev-parse', 'HEAD']))
  expect(git(a.upstream, ['rev-parse', 'main'])).toBe(main)
  expect(git(a.upstream, ['branch', '--list'])).toBe(branches)
  expect(log.filter((l) => /^(send|open) /.test(l))).toEqual(['send src main:refs/heads/asm/1'])
  expect(deliverablesOf(a.w.db, 1).findLast((d) => d.state === 'pushed')).toMatchObject({ evidence: PR })
})

/** A commit of `file` on a new fork branch `branch` cut from `from`, holding `tree`'s files when named; its sha. */
function cutOn(a: Assembly, branch: string, from: string, file: string, tree?: string): string {
  git(a.fork, ['checkout', '-q', '-b', branch, from])
  if (tree !== undefined) git(a.fork, ['checkout', tree, '--', '.'])
  writeFileSync(join(a.fork, file), `export const at = '${branch}'\n`)
  git(a.fork, ['add', '-A'])
  git(a.fork, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', branch])
  git(a.fork, ['checkout', '-q', 'main'])
  return git(a.fork, ['rev-parse', branch])
}

/** The parent's pull request open from fork branch asm/1-2, squash()'s one commit over base.sha holding asm/1's tree, and its checkout there; that commit. */
function forked(a: Assembly): string {
  opened(a)
  put(a.w.root, 1, 'fork.branch', 'asm/1-2\n')
  const cut = cutOn(a, 'asm/1-2', get(a.w.root, ID, 'base.sha').trim(), 'src/two.ts', 'asm/1'), src = srcDir(a.w.root, 1)
  put(a.w.root, 1, PR_HEAD, `${cut} ${cut}\n`)
  git(src, ['fetch', '-q', 'origin', 'asm/1-2'])
  git(src, ['reset', '-q', '--hard', cut])
  return cut
}

test('a fix lands on asm/1-2-fix, seeded at the PR head', async () => {
  const a = await landed()
  checkout(a.w.root, 1, 'acme/widget', 'asm/1')
  const old = git(a.fork, ['rev-parse', 'asm/1']), cut = forked(a)
  const log: string[] = []
  const id = Number(started(a.w.db, said(a, 'review', 'CHANGES_REQUESTED'), a.w.root, filing(log, a))?.plan)
  expect(git(a.fork, ['rev-parse', 'asm/1-2-fix'])).toBe(cut)
  const wire = { ...filing(log, a, id), heads: (...[, branch]: [string, string]): string[] => branch === 'asm/1-2' ? [PR] : [] }
  const lap = (): Promise<unknown> => tick(a.w.db, a.w.root, stub(CARRIED), undefined, quiet, wire)

  for (let at = 0; at < 3; at += 1) await lap()
  const src = srcDir(a.w.root, id)
  expect(git(src, ['config', 'cf.base'])).toBe('asm/1-2-fix')
  expect(headed(a.w.db, a.w.root, plan(a.w.db, id), wire)).toBeNull()
  built(a.w.root, id, 'export const fixed = true')
  for (let at = 0; at < 8 && plan(a.w.db, 1).step !== 5; at += 1) await lap()
  expect(plan(a.w.db, 1).step).toBe(5)
  expect(newest(a.w.db, ID)?.state).toBe('pushed')
  expect(git(a.fork, ['rev-parse', 'asm/1-2-fix'])).toBe(git(src, ['rev-parse', 'HEAD']))
  expect(git(a.fork, ['rev-parse', 'asm/1-2'])).toBe(cut)
  expect(git(a.fork, ['rev-parse', 'asm/1'])).toBe(old)
  expect(log.filter((l) => l.startsWith('send '))).toEqual([`send src ${cut}:refs/heads/asm/1-2-fix`, 'send src main:refs/heads/asm/1-2-fix'])
  const parent = srcDir(a.w.root, 1)
  for (let at = 0; at < 3 && !cloned(parent); at += 1) await lap()
  expect(eventsOf(a.w.db, 1, 'swallowed')).toEqual([])
  expect(git(parent, ['branch', '--show-current'])).toBe('asm/1-2')
  expect(git(parent, ['rev-parse', 'HEAD'])).toBe(git(a.fork, ['rev-parse', 'asm/1-2-fix']))
})

/** The parent back at step 3 on its PR's asm/1-2, after `fix` puts our fork's asm/1-2-fix. */
async function fixing(fix: (a: Assembly) => void): Promise<{ a: Assembly; src: string; fired: Fired[] }> {
  const a = await landed()
  await laps(a, 4, watched([], a.w.root, 1))
  forked(a)
  fix(a)
  rewind(a.w.db, 1, 3)
  return { a, src: srcDir(a.w.root, 1), fired: await tick(a.w.db, a.w.root, stub(CARRIED), undefined, undefined, watched([], a.w.root, 1)) }
}

test('a parent fast-forwards over asm/1-2 to asm/1-2-fix', async () => {
  const { a, src, fired } = await fixing((b) => void cutOn(b, 'asm/1-2-fix', 'asm/1-2', 'src/fix.ts'))
  expect(fired.flatMap((f) => f.spans)).not.toContain('base:unassembled')
  expect(newest(a.w.db, ID)?.state).toBe('pushed')
  expect(git(src, ['rev-parse', 'HEAD'])).toBe(git(a.fork, ['rev-parse', 'asm/1-2-fix']))
})

test('a part landed on asm/1 past the PR head sends it back', async () => {
  const { a, fired } = await fixing((b) => {
    const late = cutOn(b, 'late', 'asm/1', 'src/fix.ts'), digest = '0'.repeat(64)
    git(b.fork, ['branch', '-f', 'asm/1', late])
    git(b.fork, ['branch', 'asm/1-2-fix', 'asm/1-2'])
    pushedRow(b.w.db, { plan: ID, step: 8, seat: 'typescript_specialist', diff_digest: digest, evidence: late }, decide(b.w.db, 'plan', ID, digest, null))
  })
  expect(fired).toContainEqual(expect.objectContaining({ plan: 1, step: 3, outcome: 'needs_ceo', spans: ['base:unassembled', 'plan 2'],
    note: expect.stringMatching(/^asm\/1-2-fix lacks the landed commit of plan 2;/) as unknown }))
  expect(newest(a.w.db, ID)?.state).toBe('approved')
  expect(plan(a.w.db, ID)).toMatchObject({ step: 3 })
})

test('D4 D5 a comment rewinds to 1; a failed filing adds no part', async () => {
  const a = await landed()
  opened(a)
  const wire = { ...watched([], a.w.root, 1), file: (): string => { throw new Error('gh is down') } }
  const parts = (): unknown[] => partsOf(a.w.db, 1)

  started(a.w.db, said(a, 'comment', null), a.w.root, wire)
  expect(plan(a.w.db, 1)).toMatchObject({ step: 1, state: 'queued' })
  expect(maybe(a.w.root, 1, 'refusal.md')).toBeNull()

  stampHead(a.w.db, 1, '0'.repeat(64))
  requeue(a.w.db, 1, 9)
  end(a.w.db, 1, 'done')
  started(a.w.db, said(a, 'review', 'CHANGES_REQUESTED'), a.w.root, wire)
  expect(plan(a.w.db, 1)).toMatchObject({ step: 2, state: 'blocked_on_ceo' })
  expect(parts()).toHaveLength(1)
  expect(get(a.w.root, 1, 'refusal.md')).toContain('rename expires to expiry')
})

test('D5 a part plan is not the kernel\'s, its repo the target\'s', () => {
  const a = assembling()
  expect(kernelPlan(plan(a.w.db, ID))).toBe(false)
  expect(repoOf(a.w.db, plan(a.w.db, ID))).toBe('acme/widget')
})
