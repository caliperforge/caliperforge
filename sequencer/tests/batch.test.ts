import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { approve as approveCard, batch, refuse as refuseCard } from '../../cli/batch.ts'
import type { Pr } from '../../cli/gh.ts'
import { close, settled } from '../../cli/session.ts'
import { approvalsOf, headApproved, headDigest, refusedPush, signedHead } from '../../store/approvals.ts'
import { deliverablesOf, newest } from '../../store/deliverables.ts'
import { classOf, dispositionsOf } from '../../store/dispositions.ts'
import type { Db } from '../../store/index.ts'
import { advance, end, pipeNamed, putPlan, rewind, titles } from '../../store/plans.ts'
import { bySubject, open as openProposals } from '../../store/proposals.ts'
import { latest } from '../../store/rulings.ts'
import { eventsOf, ofKind, pointers, runAt } from '../../store/events.ts'
import { graded, others, record, type SignalRow } from '../../store/signals.ts'
import { capture } from '../capture.ts'
import { approvedPlan } from '../approve.ts'
import { approve as approvePublish } from '../card.ts'
import type { Fired, Outcome } from '../kind.ts'
import { profile } from '../../store/profile.ts'
import { carried, COMMIT, follow, forkCi, headOf, messageOf, prBody, push, sent as next, type Wire } from '../push.ts'
import { started, words } from '../signals.ts'
import { unanswered } from '../ready.ts'
import { unread } from '../../cli/inbox.ts'
import { fetchMain, get, maybe, mergeMain, put, srcDir } from '../workspace.ts'
import { tick } from '../index.ts'
import { approve, CARRIED, internalPlan, once, plan, PR as URL, runsOn, SEEDED, stub, tip, watched, world, type World } from './world.ts'

afterEach(() => { vi.unstubAllEnvs() })

const TRANSCRIPT = [
  'RULING push.digest = approval_matches_head_and_the_hook',
  'the ceo said a lot of other things here and none of them are written anywhere',
  'WORK batch.card = show_the_change_and_the_marks',
  'ORDERING p7.comms = after_p6',
  'WORLD fork.ci = green',
  'MEASUREMENT tick.interval = 300s',
].join('\n')

const SHA = 'a'.repeat(40)
const REVIEWED = `Last reviewed commit: [fix](https://github.com/acme/widget/commit/${SHA})`

const QUIET = { autoReview: [], strictness: 1, customContext: { rules: [], files: [] } }

const pr = (over: Partial<Pr> = {}): Pr => ({
  number: 7, url: URL, state: 'OPEN', mergedAt: null, mergedBy: null, reviewDecision: null,
  comments: [], reviews: [], statusCheckRollup: [], ...over,
})

const gitOf = (w: World) => (args: string[]): string => execFileSync('git', args, { cwd: srcDir(w.root, 1), encoding: 'utf8' }).trim()

/** The world as `world()` opens it. */
const FRESH = once(() => world())
/** An approved outside plan ticked to step 7, its card ready. */
const AT_BATCH = once(async () => {
  const w = world()
  approve(w.db, w.target)
  for (let at = 0; at < 7; at += 1) {
    if (at === 2) writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "hey"\n')
    await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1))
  }
  expect(plan(w.db, 1).step).toBe(7)
  return w
})
/** AT_BATCH signed and pushed, its pull request open. */
const PUSHED = once(async () => {
  const w = await AT_BATCH()
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  published(w, watched([], w.root, 1))
  return w
})
/** PUSHED rewound to review and lapped back to step 7 with its pull request open. */
const REROUND = once(async () => {
  const w = await PUSHED()
  rewind(w.db, 1, 4)
  expect(plan(w.db, 1).head_digest).toBeNull()
  for (let at = 0; at < 3; at += 1) await lap(w)
  return w
})
/** An approved outside plan ticked to step 7 through a wire that sends to the fork. */
const ROUNDED = once(async () => {
  const w = world()
  approve(w.db, w.target)
  const sent: string[] = []
  await round(w, pushing(w, sent), 'hey', 7)
  expect(plan(w.db, 1).step).toBe(7)
  sentEach(sent, tipsOf(w))
  return w
})
/** ROUNDED rewound to review on a carried hand-back and ticked back to step 7. */
const REFOLLOWED = once(async () => {
  const w = await ROUNDED()
  put(w.root, 1, 'step-2.handback.md', CARRIED)
  rewind(w.db, 1, 4)
  await round(w, pushing(w), 'hello', 3)
  return w
})

test('a card per ready plan and open proposal, with checks', async () => {
  const w = await AT_BATCH()
  const card = batch(w.db, w.root)[0]
  expect(card).toMatchObject({ kind: 'plan', id: 1, title: 'acme/widget#12 widget-12-a1' })
  expect(card?.digest).toBe(headDigest(headOf(w.root, 1).sha))
  expect(card?.change).toBe('  1 file(s)\t+1\t-1')
  expect(card?.text).toBe('the ask asks for it.\n\nadd `hello()`.\n\nCI is green on our fork at this head.\n\nAddresses #12.')
  expect(card?.marks).toEqual([
    { name: 'pre_review', ok: true }, { name: 'review', ok: true },
    { name: 'senior_review', ok: true }, { name: 'ready', ok: true },
  ])
})

test('newest is the plan\'s highest-id row, or null', async () => {
  const w = await AT_BATCH()
  expect(newest(w.db, 99)).toBeNull()
  expect(newest(w.db, 1)).toMatchObject({ plan_id: 1, state: 'ready' })
})

test('push needs an approval row, then pushes and opens the pr', async () => {
  const w = await AT_BATCH()
  const sent: string[] = []
  const wire = watched(sent, w.root, 1)
  expect(push(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'refuse' })
  expect(sent).toEqual([])
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  expect(published(w, wire)).toMatchObject({ outcome: 'pass' })
  expect(sent).toEqual(['send src widget-12-a1', 'unrehearse caliperforge/widget widget-12-a1-next', 'open acme/widget caliperforge:widget-12-a1'])
  expect(deliverablesOf(w.db, 1).at(-1)).toEqual({ state: 'pushed', evidence: URL })
})

test('outside branch: one commit, brief title, no upstream number', async () => {
  const w = await AT_BATCH()
  const log = execFileSync('git', ['log', '--format=%B%x00', 'refs/remotes/upstream/main..HEAD'],
    { cwd: srcDir(w.root, 1), encoding: 'utf8' }).split('\0').map((m) => m.trim()).filter((m) => m !== '')
  expect(log).toEqual(['hello\n\nadd `hello()`.\n\nthe ask asks for it.'])
  expect(maybe(w.root, 1, COMMIT)).toBeNull()
})

test('a body the card set is the one the pull request opens with', async () => {
  const w = await AT_BATCH()
  put(w.root, 1, 'pr.md', 'Adds the defaults-table item.\n\nAddresses #12.\n')
  const bodies: string[] = []
  const wire = { ...watched([], w.root, 1), open: (...args: [string, string, string, string]) => {
    bodies.push(readFileSync(args[3], 'utf8'))
    return URL
  } }
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  expect(published(w, wire)).toMatchObject({ outcome: 'pass' })
  expect(bodies).toEqual(['Adds the defaults-table item.\n\nAddresses #12.\n'])
})

test('pre-push hook checks ceo sign-off on main, not the fork', async () => {
  const w = await AT_BATCH()
  const sha = headOf(w.root, 1).sha
  const onto = (ref: string): string[] => refusedPush(w.db, `refs/heads/x ${sha} ${ref} ${'0'.repeat(40)}\n`)
  expect(headApproved(w.db, sha)).toBe(false)
  expect(onto('refs/heads/main')).toEqual([sha])
  expect(onto('refs/heads/widget-12-a1')).toEqual([])
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  expect(headApproved(w.db, sha)).toBe(true)
  expect(onto('refs/heads/main')).toEqual([])
  expect(headApproved(w.db, 'f'.repeat(40))).toBe(false)
})

test('each comment, review, bot review and merge on our pr, once', async () => {
  const w = await PUSHED()
  const view = pr({
    comments: [{ id: 'c1', author: { login: 'maintainer' }, body: 'please split this', createdAt: '2026-09-17T10:00:00Z' }],
    reviews: [{ id: 'r1', author: { login: 'greptile-apps[bot]' }, body: `score 4/5\n\n${REVIEWED}`, submittedAt: '2026-09-17T11:00:00Z' }],
    statusCheckRollup: [{ name: 'build', conclusion: 'FAILURE' }],
  })
  expect(capture(w.db, () => view).map((s) => s.kind)).toEqual(['comment', 'bot_review', 'ci_red'])
  expect(capture(w.db, () => view)).toEqual([])
  expect(others(w.db, SEEDED).map((s) => ({ kind: s.kind, author: s.author, score: s.score, pr: s.pr, plan: s.plan }))).toEqual([
    { kind: 'comment', author: 'maintainer', score: null, pr: 7, plan: 1 },
    { kind: 'bot_review', author: 'greptile-apps[bot]', score: 4, pr: 7, plan: 1 },
    { kind: 'ci_red', author: 'ci', score: null, pr: 7, plan: 1 },
  ])
})

/** A review bot's 5/5 summary comment does not rewind a finished job or ask a person. */
test('a review bot\'s summary is its score, not a person asking', async () => {
  const w = await PUSHED()
  const summary = (n: number): string => `<h2><a href="https://app.greptile.com"><picture></picture></a>Confidence Score: ${String(n)}/5</h2>\n\n1 of 2 files\n\n${REVIEWED}`
  const view = pr({ comments: [
    { id: 'g1', author: { login: 'greptile-apps' }, body: summary(5), createdAt: new Date(Date.now() + 1000).toISOString() },
    { id: 'g2', author: { login: 'greptile-apps' }, body: summary(3), createdAt: new Date(Date.now() + 2000).toISOString() },
  ] })
  const [five, three] = capture(w.db, () => view)
  if (five === undefined || three === undefined) throw new Error('two signals expected')
  expect([five.kind, five.score, three.kind, three.score]).toEqual(['bot_review', 5, 'bot_review', 3])
  expect(started(w.db, five)).toBeNull()
  expect(started(w.db, three)).toMatchObject({ step: 4 })
})

test('Greptile summary is kept with its head; old format is not', async () => {
  const w = await PUSHED()
  const at = new Date(Date.now() + 1000).toISOString()
  const view = pr({ comments: [
    { id: 'g1', author: { login: 'greptile-apps' }, body: `Confidence Score: 4/5\n\n${REVIEWED}`, createdAt: at },
    { id: 'g2', author: { login: 'greptile-apps' }, body: 'Confidence Score: 4/5', createdAt: at },
  ] })
  expect(capture(w.db, () => view).map((s) => s.external_id)).toEqual([`g1@${SHA}`])
  expect(others(w.db, SEEDED).map((s) => ({ external_id: s.external_id, score: s.score, head: s.head }))).toEqual([{ external_id: `g1@${SHA}`, score: 4, head: SHA }])
})

const summaryAt = (head: string): Pr => pr({ comments: [{ id: 'g1', author: { login: 'greptile-apps[bot]' },
  body: `Confidence Score: 4/5\n\n${REVIEWED.replace(SHA, head)}`, createdAt: new Date(Date.now() + 1000).toISOString() }] })

test('an edited summary at a new head rewinds a done plan to build', async () => {
  const w = await PUSHED()
  const later = 'c'.repeat(40)
  const p1 = { id: 14, commit_id: later, original_commit_id: later, path: 'src/hello.ts', line: 4, original_line: 4, body: 'P1 the mint is dropped', user: { login: 'greptile-apps[bot]' } }
  const list = (args: string[]): unknown => (args[0] === 'api' ? [...INLINE, p1] : [])
  capture(w.db, () => summaryAt(SHA), w.root, list)
  end(w.db, 1, 'done')
  const [edited] = capture(w.db, () => summaryAt(later), w.root, list)
  if (edited === undefined) throw new Error('a bot review at the new head expected')
  expect(others(w.db, SEEDED).map((s) => s.external_id)).toEqual([`g1@${SHA}`, `g1@${later}`])
  expect(started(w.db, edited, w.root)).toMatchObject({ plan: 1, step: 2 })
  expect(get(w.root, 1, 'refusal.md')).toContain('- G14 src/hello.ts:4 P1 the mint is dropped')
})

test('a summary already scored at its head is not recorded again', async () => {
  const w = await PUSHED()
  record(w.db, { repo: 'acme/widget', pr: 7, kind: 'bot_review', author: 'greptile-apps[bot]', at: new Date().toISOString(),
    external_id: 'g1', score: 4, plan: 1, head: SHA })
  expect(capture(w.db, () => summaryAt(SHA))).toEqual([])
  expect(capture(w.db, () => pr({ comments: summaryAt(SHA).comments.map((c) => ({ ...c, body: c.body.replace('4/5', '3/5') })) }))).toEqual([])
})

test('our words are no signal; theirs and review state are kept', async () => {
  const w = await PUSHED()
  const view = pr({
    author: { login: 'michael-moffett' },
    comments: [
      { id: 'c1', author: { login: 'michael-moffett' }, body: '@efe this rounds out the languages', createdAt: '2026-09-17T09:00:00Z' },
      { id: 'c2', author: { login: 'maintainer' }, body: 'can you add PHP too?', createdAt: '2026-09-17T10:00:00Z' },
    ],
    reviews: [{ id: 'r1', author: { login: 'maintainer' }, body: 'rename this', submittedAt: '2026-09-17T11:00:00Z', state: 'CHANGES_REQUESTED' }],
  })
  expect(capture(w.db, () => view).map((s) => [s.kind, s.author, s.body, s.state])).toEqual([
    ['comment', 'maintainer', 'can you add PHP too?', null],
    ['review', 'maintainer', 'rename this', 'CHANGES_REQUESTED'],
  ])
})

test('changes requested and a comment both go to the brief', async () => {
  const w = await PUSHED()
  const said = (id: string, state: string | undefined, body: string): SignalRow[] => capture(w.db, () => pr({
    reviews: [{ id, author: { login: 'maintainer' }, body, submittedAt: new Date(Date.now() + 60_000).toISOString(),
      ...(state === undefined ? {} : { state }) }],
  }))
  let ask = get(w.root, 1, 'ask.md')
  for (const [id, state, body] of [['r1', 'CHANGES_REQUESTED', 'rename expires to expiry'], ['r2', 'COMMENTED', 'why 120 and not 60?']] as const) {
    const [asked] = said(id, state, body) as [SignalRow]
    const none = { data: { repository: { pullRequest: { reviewThreads: { totalCount: 0, nodes: [] } } } } }
    expect(started(w.db, asked, w.root, { ...watched([], w.root, 1), merged: () => none })).toMatchObject({ plan: 1, step: 1 })
    expect(plan(w.db, 1)).toMatchObject({ step: 1, state: 'running' })
    ask = `${ask.trimEnd()}\n\n${words(asked)}`
    expect(get(w.root, 1, 'ask.md')).toBe(ask)
    expect(words(asked)).toContain(body)
  }
  expect(maybe(w.root, 1, 'refusal.md')).toBe(null)
  expect(unread(w.root).map((e) => [e.kind, e.step])).toEqual([['asked', 1], ['asked', 1]])
})

test('a round on an open pr pushes its branch, opening no other', async () => {
  const w = await PUSHED()
  const sent: string[] = []
  const wire = watched(sent, w.root, 1)
  rewind(w.db, 1, 4)
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, () => pr(), wire)
  expect(sent).toEqual([`send src ${tip(w.root, 1)}:refs/heads/widget-12-a1-next`, 'rehearse caliperforge/widget widget-12-a1-next'])
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  advance(w.db, plan(w.db, 1), 8)
  expect(published(w, wire)).toMatchObject({ outcome: 'pass', note: `pushed widget-12-a1 onto ${URL}` })
  expect(sent.slice(2)).toEqual(['send src widget-12-a1', 'unrehearse caliperforge/widget widget-12-a1-next'])
})

test.each([{ is: 'a changed', md: 'Also covers the defaults table.\n' }, { is: 'an unchanged', md: null }])('$is pr.md describes the open pr', { timeout: 90_000 }, async ({ md }) => {
  const w = await REROUND()
  const before = get(w.root, 1, 'pr.md')
  const described: [string, number, string][] = []
  const wire: Wire = { ...watched([], w.root, 1), describe: (...args) => void described.push(args) }
  if (md !== null) put(w.root, 1, 'pr.md', md)
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  advance(w.db, plan(w.db, 1), 8)
  expect(published(w, wire)).toMatchObject({ outcome: 'pass' })
  expect(described).toEqual([['acme/widget', 7, md ?? before]])
})

test('an open pr round conflicting with main goes back', { timeout: 90_000 }, async () => {
  const w = await PUSHED()
  const sent: string[] = []
  const wire = watched(sent, w.root, 1)
  const upstream = join(w.root, 'remotes/acme/widget')
  rewind(w.db, 1, 4)
  writeFileSync(join(upstream, 'src/hello.ts'), 'export const hello = (): string => "upstream"\n')
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'main moves on'], { cwd: upstream })
  const fired: Fired[] = []
  for (let at = 0; at < 6 && !fired.some((f) => f.step === 6); at += 1) fired.push(...await tick(w.db, w.root, stub(CARRIED), undefined, () => pr(), wire))
  expect(fired.find((f) => f.step === 6)).toMatchObject({ outcome: 'pass', spans: ['base:conflict'] })
  expect(plan(w.db, 1).step).toBe(3)
  expect(sent).toEqual([])
  expect(await tick(w.db, w.root, stub(CARRIED), undefined, () => pr(), wire)).toMatchObject([{ step: 3, outcome: 'refuse', spans: ['src/hello.ts'] }])
  expect(plan(w.db, 1)).toMatchObject({ step: 2, state: 'running' })
})

test('a fork -next HEAD lacks is folded onto, never forced', { timeout: 90_000 }, async () => {
  const w = await PUSHED()
  const src = srcDir(w.root, 1)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim()
  git(['push', '-q', 'origin', 'widget-12-a1'])
  const stale = git(['-c', 'user.email=cf@caliperforge.dev', '-c', 'user.name=caliperforge', 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'stale'])
  git(['push', '-q', 'origin', `${stale}:refs/heads/widget-12-a1-next`])
  const sent: string[] = []
  const wire = pushing(w, sent)
  rewind(w.db, 1, 4)
  writeFileSync(join(src, 'src/hello.ts'), 'export const hello = (): string => "hi"\n')
  for (let at = 0; at < 3; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, () => pr(), wire)
  expect(sent).toEqual([`send src ${tip(w.root, 1)}:refs/heads/widget-12-a1-next`, 'rehearse caliperforge/widget widget-12-a1-next'])
  git(['merge-base', '--is-ancestor', stale, tip(w.root, 1)])
  expect(() => git(['merge-base', '--is-ancestor', stale, 'HEAD'])).toThrow()
  expect(git(['rev-parse', 'HEAD^'])).toBe(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1']).split('\t')[0])
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  advance(w.db, plan(w.db, 1), 8)
  const head = git(['rev-parse', 'HEAD'])
  published(w, wire)
  expect(git(['rev-parse', 'HEAD'])).toBe(head)
  expect(sent.slice(2)).toEqual(['send src widget-12-a1', 'unrehearse caliperforge/widget widget-12-a1-next'])
  expect(sent.filter((l) => l.includes('--force') || l.includes('+refs'))).toEqual([])
})

/** `ticks` ticks, with `src/hello.ts` saying `said` from the review on, so senior passes the bytes ready reads. */
async function round(w: World, wire: Wire, said: string, ticks: number): Promise<void> {
  for (let at = 0; at < ticks; at += 1) {
    if (at === ticks - 3) writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), `export const hello = (): string => "${said}"\n`)
    await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  }
}

/** The watched wire on `w`, each send also pushed to the fork. */
function pushing(w: World, sent: string[] = []): Wire {
  const log = watched(sent, w.root, 1)
  return { ...log, send: (dir: string, ref: string) => {
    log.send(dir, ref)
    execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir })
  } }
}

const tipsOf = (w: World): string[] => get(w.root, 1, 'next.tips').trim().split('\n').map((l) => l.slice(0, 40))

/** Each send in `sent` is one of `tips` onto -next, and each of `tips` was sent. */
function sentEach(sent: string[], tips: string[]): void {
  expect(new Set(sent.filter((l) => l.startsWith('send ')))).toEqual(new Set(tips.map((t) => `send src ${t}:refs/heads/widget-12-a1-next`)))
}

test('pre-pr rounds move -next; push sends the branch', async () => {
  const w = await ROUNDED()
  const git = gitOf(w)
  const sent: string[] = []
  const wire = pushing(w, sent)
  const first = git(['rev-parse', 'HEAD'])
  const shipped = tipsOf(w).length
  rewind(w.db, 1, 4)
  await round(w, wire, 'ho', 3)
  expect(plan(w.db, 1).step).toBe(7)
  expect(git(['rev-parse', 'HEAD^'])).toBe(git(['merge-base', 'HEAD', 'refs/remotes/upstream/main']))
  expect(git(['rev-parse', 'HEAD'])).not.toBe(first)
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1-next']).split('\t')[0]).toBe(tip(w.root, 1))
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1'])).toBe('')
  const tips = tipsOf(w)
  sentEach(sent, tips.slice(shipped))
  expect(tips.map((t) => JSON.parse(git(['show', `${t}:greptile.json`])) as unknown)).toEqual(tips.map(() => QUIET))
  tips.reduce((older, newer) => { git(['merge-base', '--is-ancestor', older, newer]); return newer })
  expect(git(['ls-tree', '-r', 'widget-12-a1', 'greptile.json'])).toBe('')
  expect(git(['log', '--format=%H', 'widget-12-a1']).split('\n').filter((h) => tips.includes(h))).toEqual([])
  const held = (): string => next(w.db, w.root, plan(w.db, 1), 'acme/widget', wire).tip
  expect([held(), held()]).toEqual([tip(w.root, 1), tip(w.root, 1)])
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  advance(w.db, plan(w.db, 1), 8)
  const before = sent.length
  published(w, wire)
  expect(sent.slice(before)).toEqual(['send src widget-12-a1', 'unrehearse caliperforge/widget widget-12-a1-next',
    'open acme/widget caliperforge:widget-12-a1'])
})

const SIGNS = String.raw`printf '\n[GNUPG:] SIG_CREATED \n' >&2
printf -- '-----BEGIN PGP SIGNATURE-----\n\nc2ln\n-----END PGP SIGNATURE-----\n'`

/** The checkout signs through `gpg`. */
function signs(w: World, gpg: string): void {
  vi.stubEnv('GIT_CONFIG_COUNT', '0')
  const program = join(w.root, 'gpg.sh')
  writeFileSync(program, `#!/bin/sh\ncat >/dev/null\n${gpg}\n`, { mode: 0o755 })
  execFileSync('git', ['config', 'commit.gpgsign', 'true'], { cwd: srcDir(w.root, 1) })
  execFileSync('git', ['config', 'gpg.program', program], { cwd: srcDir(w.root, 1) })
}

/** The checkout signs through `gpg`, and HEAD is amended to a head no tip carries yet. */
function signer(w: World, gpg: string): (args: string[]) => string {
  signs(w, gpg)
  const src = srcDir(w.root, 1)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim()
  writeFileSync(join(src, 'src/hello.ts'), 'export const hello = (): string => "signed"\n')
  git(['-c', 'commit.gpgsign=false', '-c', 'user.email=cf@caliperforge.dev', '-c', 'user.name=caliperforge',
    'commit', '-qa', '--amend', '--no-edit'])
  return git
}

test('a -next tip is signed where the checkout signs', async () => {
  const w = await AT_BATCH()
  const git = signer(w, SIGNS)
  const { tip: signed } = next(w.db, w.root, plan(w.db, 1), 'acme/widget', watched([], w.root, 1))
  expect(get(w.root, 1, 'next.tips')).toContain(`${signed} ${git(['rev-parse', 'HEAD'])}\n`)
  expect(get(w.root, 1, 'next.rules')).toContain(`${signed} escapes 0, their reviewer 0, maintainer decisions 0, ours 0\n`)
  expect(git(['cat-file', 'commit', signed])).toMatch(/^gpgsig /m)
  expect(JSON.parse(git(['show', `${signed}:greptile.json`])) as unknown).toEqual(QUIET)
})

test('a target running Greptile gets its .greptile tip', async () => {
  const w = await AT_BATCH()
  const src = srcDir(w.root, 1)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim()
  writeFileSync(join(src, 'src/hello.ts'), 'export const hello = (): string => "mirrored"\n')
  git(['-c', 'commit.gpgsign=false', '-c', 'user.email=cf@caliperforge.dev', '-c', 'user.name=caliperforge',
    'commit', '-qa', '--amend', '--no-edit'])
  const harvest = (args: string[]): unknown => args[0] === 'pr' ? [{ number: 1, statusCheckRollup: [{ name: 'Greptile Review' }] }] : []
  const { tip: made } = next(w.db, w.root, plan(w.db, 1), 'acme/widget', { ...watched([], w.root, 1), harvest })
  expect(git(['ls-tree', '-r', '--name-only', made, '--', 'greptile.json', '.greptile'])).toBe('.greptile/config.json\n.greptile/rules.md')
  expect(git(['log', '-1', '--format=%s', made])).toBe('.greptile/rules.md, .greptile/config.json: review on request only')
  expect(get(w.root, 1, 'next.rules')).not.toContain(made)
})

test('a signature that fails sends no unsigned tip', async () => {
  const w = await AT_BATCH()
  signer(w, 'exit 1')
  const tips = get(w.root, 1, 'next.tips')
  const sent: string[] = []
  expect(() => next(w.db, w.root, plan(w.db, 1), 'acme/widget', watched(sent, w.root, 1))).toThrow()
  expect([sent, get(w.root, 1, 'next.tips')]).toEqual([[], tips])
})

/** Two rounds signed at step 8, then a first push whose `open` throws once, after the fold went out. */
async function folded(): Promise<{ w: World; wire: Wire; git: (args: string[]) => string; approval: number | null }> {
  const w = await REFOLLOWED()
  const wire = pushing(w)
  const git = gitOf(w)
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  advance(w.db, plan(w.db, 1), 8)
  const approval = signedHead(w.db, 1, headDigest(git(['rev-parse', 'HEAD'])))
  let opens = 0
  const flaky = { ...wire, open: (...args: Parameters<Wire['open']>): string => {
    opens += 1
    if (opens === 1) throw new Error('HTTP 502')
    return wire.open(...args)
  } }
  expect(() => published(w, flaky)).toThrow('HTTP 502')
  return { w, wire: flaky, git, approval }
}

test('the first push sends one commit titled as the pr', async () => {
  const w = await REFOLLOWED()
  const git = gitOf(w)
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  advance(w.db, plan(w.db, 1), 8)
  const tree = git(['rev-parse', 'HEAD^{tree}'])
  expect(published(w, pushing(w))).toMatchObject({ outcome: 'pass' })
  const sent = git(['ls-remote', 'origin', 'refs/heads/widget-12-a1']).split('\t')[0] ?? ''
  git(['merge-base', '--is-ancestor', 'refs/remotes/upstream/main', sent])
  const log = git(['log', '--format=%B%x00', `refs/remotes/upstream/main..${sent}`]).split('\0').map((m) => m.trim()).filter((m) => m !== '')
  expect(log).toEqual(['hello\n\nthe ask asks for it.'])
  expect(git(['rev-parse', `${sent}^{tree}`])).toBe(tree)
})

test('a push resumed after open threw opens on the fold', async () => {
  const { w, wire, git, approval } = await folded()
  const head = git(['rev-parse', 'HEAD'])
  expect(push(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'pass', note: `pushed widget-12-a1 as ${URL}` })
  expect(git(['rev-parse', 'HEAD'])).toBe(head)
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1']).split('\t')[0]).toBe(head)
  expect(newest(w.db, 1)).toMatchObject({ state: 'pushed', approval_id: approval, evidence: URL })
})

test('a head committed after the fold is refused', async () => {
  const { w, wire, git } = await folded()
  const before = git(['ls-remote', 'origin', 'refs/heads/widget-12-a1'])
  writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "later"\n')
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'later'])
  const sent: string[] = []
  expect(push(w.db, w.root, plan(w.db, 1), { ...wire, send: (...[, ref]: Parameters<Wire['send']>) => void sent.push(ref) }))
    .toMatchObject({ outcome: 'refuse', spans: ['approvals'] })
  expect(sent).toEqual([])
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1'])).toBe(before)
})

test('a second round is one commit with the brief message', async () => {
  const w = await ROUNDED()
  const git = gitOf(w)
  const wire = pushing(w)
  put(w.root, 1, 'step-2.handback.md', 'Renamed.\n\n---\nsummary: rename hello\ndone:\n  - id: D1\n---\n')
  rewind(w.db, 1, 4)
  await round(w, wire, 'hello', 3)
  expect(plan(w.db, 1).step).toBe(7)
  expect(git(['rev-parse', 'HEAD^'])).toBe(git(['merge-base', 'HEAD', 'refs/remotes/upstream/main']))
  const message = git(['log', '-1', '--format=%B'])
  expect(message).toBe(messageOf(w.root, 1, profile(w.root, 'acme/widget')))
  expect(message).not.toContain('rename hello')
  const head = git(['rev-parse', 'HEAD'])
  next(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect(git(['rev-parse', 'HEAD'])).toBe(head)
})

/** A round on a branch the fork shows, whose first send then runs `after` on the checkout and keeps the head it leaves. */
async function sending(after: (git: (args: string[]) => string, w: World) => void): Promise<{ w: World; git: (args: string[]) => string; wire: Wire; sent: string[]; left: string[] }> {
  const w = await PUSHED()
  const src = srcDir(w.root, 1)
  const git = (args: string[]): string => execFileSync('git', args, { cwd: src, encoding: 'utf8' }).trim()
  git(['push', '-q', 'origin', 'widget-12-a1'])
  writeFileSync(join(src, 'src/hello.ts'), 'export const hello = (): string => "hi"\n')
  const sent: string[] = []
  const left: string[] = []
  const log = watched(sent, w.root, 1)
  const wire = { ...log, send: (dir: string, ref: string) => {
    log.send(dir, ref)
    if (left.length > 0) return
    after(git, w)
    left.push(git(['rev-parse', 'HEAD']), git(['rev-parse', 'HEAD^{tree}']))
  } }
  return { w, git, wire, sent, left }
}

const committing = (...args: string[]) => (git: (args: string[]) => string): void => void git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', ...args])

test.each([
  { is: 'an amended', after: committing('--amend', '-qm', 'fix: rename hello') },
  { is: 'a two-commit', after: committing('--allow-empty', '-qm', 'second') },
])('$is head over the fork is folded once', async ({ after }) => {
  const { w, git, wire, sent, left } = await sending(after)
  expect(forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)).toMatchObject({ outcome: 'pass', held: true, spans: ['fold'] })
  const head = git(['rev-parse', 'HEAD'])
  const sends = sent.filter((l) => l.startsWith('send '))
  const folded = sends[1]?.slice('send src '.length, 'send src '.length + 40) ?? ''
  expect([sends.length, sends[1], carried(w.root, 1, folded)]).toEqual([2, `send src ${folded}:refs/heads/widget-12-a1-next`, head])
  const shown = git(['ls-remote', 'origin', 'refs/heads/widget-12-a1']).split('\t')[0] ?? ''
  expect([git(['rev-list', '--parents', '-1', 'HEAD']), git(['rev-parse', 'HEAD^{tree}']), git(['log', '-1', '--format=%B'])])
    .toEqual([`${head} ${shown}`, left[1], messageOf(w.root, 1, profile(w.root, 'acme/widget'))])
  expect(forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', watched([], w.root, 1))?.spans ?? []).not.toContain('fold')
  expect(git(['rev-parse', 'HEAD'])).toBe(head)
})

test('a branch the fork held before any pr goes out on a new one', { timeout: 90_000 }, async () => {
  const w = world()
  approve(w.db, w.target)
  const git = gitOf(w)
  const sent: string[] = []
  const wire = pushing(w, sent)
  const until = async (step: number): Promise<void> => {
    for (let at = 0; at < 20 && plan(w.db, 1).step !== step; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  }
  await until(6)
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'split'])
  const split = git(['rev-parse', 'HEAD'])
  git(['push', '-q', 'origin', 'widget-12-a1'])
  git(['reset', '-q', '--hard', 'HEAD^'])
  writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "hey"\n')
  await until(7)
  expect(plan(w.db, 1).step).toBe(7)
  expect(git(['rev-parse', 'HEAD^'])).toBe(git(['merge-base', 'HEAD', 'refs/remotes/upstream/main']))
  expect(maybe(w.root, 1, 'fork.branch')).toBe('widget-12-a1-2')
  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  expect(published(w, wire)).toMatchObject({ outcome: 'pass', note: `pushed widget-12-a1-2 as ${URL}` })
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1-2']).split('\t')[0]).toBe(git(['rev-parse', 'HEAD']))
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1']).split('\t')[0]).toBe(split)
  expect(sent.slice(-3)).toEqual(['send src widget-12-a1:refs/heads/widget-12-a1-2', 'unrehearse caliperforge/widget widget-12-a1-next',
    'open acme/widget caliperforge:widget-12-a1-2'])
  expect(sent.filter((l) => l.startsWith('send src +') || l.includes('--force'))).toEqual([])
})

test('a fold whose signature fails leaves HEAD unmoved', async () => {
  const { w, git, wire, sent, left } = await sending((git, at) => {
    committing('--amend', '-qm', 'fix: rename hello')(git)
    signs(at, 'exit 1')
  })
  expect(() => forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)).toThrow()
  expect(git(['rev-parse', 'HEAD'])).toBe(left[0])
  expect(sent.filter((l) => l.startsWith('send '))).toHaveLength(1)
})

test('a folded head the fork rejects is refused, not held', async () => {
  const { w, wire } = await sending((git, at) => {
    writeFileSync(join(srcDir(at.root, 1), 'src/hello.ts'), 'export const hello = (): string => "rejected"\n')
    committing('--amend', '-qam', 'fix: rename hello')(git)
  })
  let shown = ''
  const keeps = { ...wire, at: () => shown, send: (dir: string, ref: string) => {
    wire.send(dir, ref)
    if (shown === '') shown = ref.slice(0, 40)
  } }
  const outcome = forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', keeps)
  const folded = tipsOf(w).at(-1) ?? ''
  expect(outcome).toEqual({ outcome: 'refuse', spans: ['fork.sent'], to: 6,
    note: expect.stringContaining(`rejected refs/heads/widget-12-a1-next: it is at ${shown.slice(0, 12)}, not the pushed ${folded.slice(0, 12)}`) as string })
  expect(folded).not.toBe(shown)
})

test('a moved main is the parent of a one-commit head', { timeout: 90_000 }, async () => {
  const w = await FRESH()
  approve(w.db, w.target)
  const src = srcDir(w.root, 1)
  const upstream = join(w.root, 'remotes/acme/widget')
  const git = (args: string[], cwd = src): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const refs: string[] = []
  const log = watched([], w.root, 1)
  const wire = { ...log, send: (dir: string, ref: string) => {
    refs.push(ref)
    execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir })
  } }
  const until = async (step: number): Promise<void> => {
    for (let at = 0; at < 20 && plan(w.db, 1).step !== step; at += 1) await tick(w.db, w.root, stub(CARRIED), undefined, undefined, wire)
  }
  await until(6)
  writeFileSync(join(src, 'src/hello.ts'), 'export const hello = (): string => "hey"\n')
  expect(git(['ls-remote', 'origin', 'refs/heads/widget-12-a1-next'])).not.toBe('')
  writeFileSync(join(upstream, 'moved.ts'), 'export const moved = 1\n')
  git(['add', '-A'], upstream)
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'main moves on'], upstream)
  const main = git(['rev-parse', 'HEAD'], upstream)
  await until(7)
  expect(plan(w.db, 1).step).toBe(7)
  expect(maybe(w.root, 1, 'base.laps')).toBeNull()
  expect(git(['merge-base', 'HEAD', 'refs/remotes/upstream/main'])).toBe(main)
  expect(git(['rev-parse', 'HEAD^'])).toBe(main)
  expect(() => git(['rev-parse', '-q', '--verify', 'HEAD^2'])).toThrow()
  expect(git(['diff', '--name-only', 'refs/remotes/upstream/main...HEAD'])).toBe('src/hello.ts')
  expect(git(['log', '--no-merges', '--format=%s', 'refs/remotes/upstream/main..HEAD'])).not.toContain('main moves on')
  const head = git(['rev-parse', 'HEAD'])
  const shown = git(['ls-remote', 'origin', 'refs/heads/widget-12-a1-next'])
  next(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  expect([git(['rev-parse', 'HEAD']), git(['ls-remote', 'origin', 'refs/heads/widget-12-a1-next'])]).toEqual([head, shown])
  expect(refs.filter((r) => r.startsWith('+') || r.includes('--force'))).toEqual([])
})

test('held ticks at one tree keep the head and send once', { timeout: 90_000 }, async () => {
  const w = await PUSHED()
  const src = srcDir(w.root, 1)
  const upstream = join(w.root, 'remotes/acme/widget')
  const git = (args: string[], cwd = src): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git(['push', '-q', 'origin', 'widget-12-a1'])
  writeFileSync(join(upstream, 'moved.ts'), 'export const moved = 1\n')
  git(['add', '-A'], upstream)
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'main moves on'], upstream)
  fetchMain(src)
  mergeMain(src)
  const refs: string[] = []
  const wire = { ...watched([], w.root, 1, runsOn(w.root, 1, 'in_progress', '')),
    send: (dir: string, ref: string) => { refs.push(ref); execFileSync('git', ['push', '-q', 'origin', ref], { cwd: dir }) },
    at: (dir: string, ref: string) => execFileSync('git', ['ls-remote', 'origin', ref], { cwd: dir, encoding: 'utf8' }).split('\t')[0] ?? '' }
  const held = (minute: number): Outcome | null => {
    const at = `2026-10-26T10:0${String(minute)}:00Z`
    vi.stubEnv('GIT_AUTHOR_DATE', at)
    vi.stubEnv('GIT_COMMITTER_DATE', at)
    return forkCi(w.db, w.root, plan(w.db, 1), 'acme/widget', wire)
  }
  const shown = (): string[] => [git(['rev-parse', 'HEAD']), wire.at(src, 'refs/heads/widget-12-a1-next')]
  expect(held(1)).toMatchObject({ outcome: 'pass', held: true })
  const first = shown()
  for (const minute of [2, 3, 4, 5]) expect(held(minute)).toMatchObject({ outcome: 'pass', held: true })
  expect(refs.filter((r) => r.endsWith(':refs/heads/widget-12-a1-next'))).toHaveLength(1)
  expect(shown()).toEqual(first)
  writeFileSync(join(src, 'src/hello.ts'), 'export const hello = (): string => "later"\n')
  held(6)
  expect(refs.filter((r) => r.endsWith(':refs/heads/widget-12-a1-next'))).toHaveLength(2)
  expect(git(['rev-parse', 'HEAD^'])).toBe(wire.at(src, 'refs/heads/widget-12-a1'))
})

test('the fold onto upstream main signs as the checkout does', async () => {
  const w = await PUSHED()
  const src = srcDir(w.root, 1)
  const upstream = join(w.root, 'remotes/acme/widget')
  const git = (args: string[], cwd = src): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git(['push', '-q', 'origin', 'widget-12-a1'])
  writeFileSync(join(upstream, 'moved.ts'), 'export const moved = 1\n')
  git(['add', '-A'], upstream)
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'main moves on'], upstream)
  fetchMain(src)
  mergeMain(src)
  vi.stubEnv('GIT_CONFIG_COUNT', '0')
  const program = join(w.root, 'gpg.sh')
  writeFileSync(program, `#!/bin/sh\ncat >/dev/null\n${SIGNS}\n`, { mode: 0o755 })
  git(['config', 'gpg.program', program])
  const merged = git(['rev-parse', 'HEAD'])
  const fold = (gpgsign: string): string => {
    git(['reset', '-q', '--hard', merged])
    git(['config', 'commit.gpgsign', gpgsign])
    follow(w.root, 1, messageOf(w.root, 1))
    expect(git(['rev-parse', 'HEAD^2'])).toBe(git(['rev-parse', 'refs/remotes/upstream/main']))
    return git(['cat-file', 'commit', 'HEAD'])
  }
  expect(fold('true')).toMatch(/^gpgsig /m)
  expect(fold('false')).not.toMatch(/^gpgsig /m)
})

test('merged-code finding is an escape on the step that owns it', async () => {
  const w = await PUSHED()
  const merged = pr({
    mergedAt: '2026-09-18T09:00:00Z', mergedBy: { login: 'maintainer' },
    reviews: [{ id: 'r9', author: { login: 'maintainer' }, body: 'this is a scope problem', submittedAt: '2026-09-18T08:00:00Z' }],
  })
  capture(w.db, () => merged)
  expect(dispositionsOf(w.db)[0]).toEqual({ kind: 'escaped', defect_class: 'scope', owner: 'review', evidence: URL })
  expect(classOf('tight.comment on line 3')).toBe('tight.comment')
  expect(classOf('no class named here')).toBe('correctness')
})

test('a pr read that throws leaves a swallowed event, no signal', async () => {
  const w = await PUSHED()
  expect(capture(w.db, () => { throw new Error('HTTP 502\nbody') })).toEqual([])
  expect(ofKind(w.db, 'swallowed'))
    .toEqual([{ plan: 1, kind: 'swallowed', actor: 'reachable', outcome: 'pass', message: 'HTTP 502' }])
})

const counted = (view: () => Pr): { read: () => Pr; reads: () => number } => {
  let reads = 0
  return { read: () => { reads += 1; return view() }, reads: () => reads }
}

test('a closed pr is read once across two captures', async () => {
  const w = await PUSHED()
  const { read, reads } = counted(() => pr({ state: 'CLOSED' }))
  capture(w.db, read)
  capture(w.db, read)
  expect(reads()).toBe(1)
  expect(pointers(w.db, 'gone')).toEqual([URL])
})

test('a not-found pr is gone, not swallowed, and read once', async () => {
  const w = await PUSHED()
  const { read, reads } = counted(() => { throw new Error('GraphQL: Could not resolve to a PullRequest with the number of 7.\nbody') })
  capture(w.db, read)
  capture(w.db, read)
  expect(reads()).toBe(1)
  expect(ofKind(w.db, 'gone', 'swallowed').map((e) => e.kind)).toEqual(['gone'])
})

test('a merged pr gives its merge once, then is not read', async () => {
  const w = await PUSHED()
  const { read, reads } = counted(() => pr({ state: 'MERGED', mergedAt: '2026-09-18T09:00:00Z', mergedBy: { login: 'maintainer' } }))
  expect(capture(w.db, read).map((s) => s.kind)).toEqual(['merge'])
  expect(capture(w.db, read)).toEqual([])
  expect(reads()).toBe(1)
})

const FORKED = pr({
  number: 3, url: 'https://github.com/caliperforge/widget/pull/3',
  comments: [{ id: 'c3', author: { login: 'maintainer' }, body: 'why this?', createdAt: '2026-09-17T10:00:00Z' }],
  reviews: [{ id: 'g3', author: { login: 'greptile-apps[bot]' }, body: `Confidence Score: 4/5\n\n${REVIEWED}`, submittedAt: '2026-09-17T11:00:00Z' }],
  statusCheckRollup: [{ name: 'build', conclusion: 'FAILURE' }],
})

const SECOND = { id: 2, pipe_id: 1, target_id: 1, template: 'pr_path', state: 'running', queued_at: '2026-09-17T00:00:00.000Z', step: 7, retries: 0 } as const

const forked = (repo: string): Pr => (repo === 'caliperforge/widget' ? FORKED : pr())

const INLINE = [
  { id: 11, commit_id: SHA, original_commit_id: SHA, path: 'src/hello.ts', line: 1, original_line: 1, body: 'a mint change is lost', user: { login: 'greptile-apps[bot]' } },
  { id: 12, commit_id: SHA, original_commit_id: SHA, path: 'src/hello.ts', line: 2, original_line: 2, body: 'rename it', user: { login: 'maintainer' } },
  { id: 13, commit_id: 'b'.repeat(40), original_commit_id: 'b'.repeat(40), path:'src/hello.ts', line: 3, original_line: 3, body: 'old', user: { login: 'greptile-apps[bot]' } },
]

const listing = (heads: string[]) => (args: string[]): unknown => {
  if (args[0] === 'api') return INLINE
  const head = args[args.indexOf('--head') + 1] ?? ''
  heads.push(head)
  return head === 'widget-12-a1-next' ? [{ number: 3 }] : []
}

test('only the rehearsal bot review is kept; it takes no escape', async () => {
  const w = await PUSHED()
  expect(capture(w.db, forked, w.root, listing([]))).toEqual([])
  expect(others(w.db, SEEDED).map((s) => ({ repo: s.repo, pr: s.pr, kind: s.kind, score: s.score, head: s.head, plan: s.plan })))
    .toEqual([{ repo: 'caliperforge/widget', pr: 3, kind: 'bot_review', score: 4, head: SHA, plan: 1 }])
  capture(w.db, () => pr({ mergedAt: '2026-09-18T09:00:00Z', mergedBy: { login: 'maintainer' } }))
  expect(dispositionsOf(w.db)).toEqual([])
})

test('a rehearsal review at -next is stored at its plan HEAD', async () => {
  const w = await PUSHED()
  const head = headOf(w.root, 1).sha
  put(w.root, 1, 'next.tips', `${SHA} ${head}\n`)
  capture(w.db, forked, w.root, listing([]))
  expect(others(w.db, SEEDED).map((s) => ({ head: s.head }))).toEqual([{ head }])
  expect(graded(w.db, 1, head)).toMatchObject({ external_id: `g3@${SHA}`, score: 4 })
})

test('one summary comment at two reviewed heads is two rows', async () => {
  const w = await PUSHED()
  const later = 'c'.repeat(40)
  const moved = pr({ ...FORKED, reviews: FORKED.reviews.map((r) => ({ ...r, body: r.body.replace(SHA, later) })) })
  capture(w.db, forked, w.root, listing([]))
  capture(w.db, (repo) => (repo === 'caliperforge/widget' ? moved : pr()), w.root, listing([]))
  capture(w.db, forked, w.root, listing([]))
  expect(others(w.db, SEEDED).map((s) => s.external_id)).toEqual([`g3@${SHA}`, `g3@${later}`])
})

test('rehearsal inline findings land under the plan HEAD', async () => {
  const w = await PUSHED()
  const head = headOf(w.root, 1).sha
  put(w.root, 1, 'next.tips', `${SHA} ${head}\n`)
  capture(w.db, forked, w.root, listing([]))
  expect(maybe(w.root, 1, `findings-${head}.md`)).toBe('- G11 src/hello.ts:1 a mint change is lost\n')
})

const REVIEWED_PR = pr({ reviews: [{ id: 'g7', author: { login: 'greptile-apps[bot]' }, body: `Confidence Score: 4/5\n\n${REVIEWED}`, submittedAt: new Date().toISOString() }] })

test('real pull request inline bot findings land under its head', async () => {
  const w = await PUSHED()
  capture(w.db, () => REVIEWED_PR, w.root, (args) => (args[0] === 'api' ? INLINE : []))
  expect(maybe(w.root, 1, `findings-${SHA}.md`)).toBe('- G11 src/hello.ts:1 a mint change is lost\n')
})

test('an inline read that throws still returns the signals', async () => {
  const w = await PUSHED()
  const list = (args: string[]): unknown => { if (args[0] === 'api') throw new Error('HTTP 502\nbody'); return [] }
  const fresh = capture(w.db, () => REVIEWED_PR, w.root, list)
  expect(fresh.map((s) => s.kind)).toEqual(['bot_review'])
  expect(fresh.map((s) => started(w.db, s, w.root)?.step)).toEqual([4])
  expect(ofKind(w.db, 'swallowed')).toEqual([{ plan: 1, kind: 'swallowed', actor: 'inline', outcome: 'pass', message: 'HTTP 502' }])
})

test('a plan with no checkout is asked about no rehearsal', async () => {
  const w = await PUSHED()
  putPlan(w.db, SECOND)
  const heads: string[] = []
  capture(w.db, forked, w.root, listing(heads))
  expect(heads).toEqual(['widget-12-a1-next'])
})

test('a rehearsal list that throws is logged on its plan', async () => {
  const w = await PUSHED()
  capture(w.db, forked, w.root, () => { throw new Error('HTTP 502\nbody') })
  expect(ofKind(w.db, 'swallowed')).toEqual([{ plan: 1, kind: 'swallowed', actor: 'rehearsal', outcome: 'pass', message: 'HTTP 502' }])
})

test('an unreadable pr does not stop the pipes behind it', async () => {
  const w = await PUSHED()
  expect(capture(w.db, () => { throw new Error('gh: could not resolve host') })).toEqual([])
  expect(capture(w.db, () => pr({ comments: [{ id: 'c1', author: { login: 'maintainer' }, body: 'hi', createdAt: '2026-09-17T10:00:00Z' }] })))
    .toHaveLength(1)
})

test('a bot finding that names its class escapes under it', async () => {
  const w = await PUSHED()
  const merged = pr({
    mergedAt: '2026-09-18T09:00:00Z', mergedBy: { login: 'maintainer' },
    reviews: [
      { id: 'r1', author: { login: 'greptile[bot]' }, body: `tight.comment 4/5\n\n${REVIEWED}`, submittedAt: '2026-09-18T07:00:00Z' },
      { id: 'r2', author: { login: 'maintainer' }, body: 'this is a scope problem', submittedAt: '2026-09-18T08:00:00Z' },
    ],
  })
  capture(w.db, () => merged)
  expect(dispositionsOf(w.db).map((d) => d.defect_class)).toEqual(['tight.comment', 'scope'])
})

test('an approval that cannot settle its row records nothing', async () => {
  const w = await AT_BATCH()
  const path = `${w.root}/one.md`
  writeFileSync(path, 'RULING batch.card = change_text_and_marks\n')
  close(w.db, path, () => null)
  const id = Number(openProposals(w.db)[0]?.id)
  expect(() => approveCard(w.db, w.root, 'proposal', id, 'ceo')).toThrow(/names no issue/)
  expect(approvalsOf(w.db, 'proposal')).toEqual([])
  expect(openProposals(w.db)).toHaveLength(1)
})

test('signing a plan logs one signoff event with who signed', async () => {
  const w = await AT_BATCH()
  refuseCard(w.db, w.root, 'plan', 1, 'not_yet', 'ceo')
  approveCard(w.db, w.root, 'plan', 1, 'coo')
  expect(eventsOf(w.db, 1, 'signoff')).toEqual([
    { actor: 'ceo', outcome: 'refuse', message: 'not_yet' },
    { actor: 'coo', outcome: 'pass', message: headDigest(headOf(w.root, 1).sha).slice(0, 12) },
  ])
  expect(approvalsOf(w.db, 'plan')).toEqual([{ decision: 'refused', reason: 'not_yet' }, { decision: 'approved', reason: null }])
})

test('a ready plan with no checkout stays listed, unsignable', async () => {
  const w = await AT_BATCH()
  putPlan(w.db, SECOND)
  const blind = batch(w.db, w.root).find((c) => c.id === 2)
  expect(blind).toMatchObject({ kind: 'plan', digest: '', marks: [{ name: 'bytes on the branch', ok: false }] })
  expect(() => approveCard(w.db, w.root, 'plan', 2, 'ceo')).toThrow(/no bytes on its branch/)
  expect(eventsOf(w.db, 2, 'signoff')).toEqual([])
  expect(() => headOf(w.root, 2)).toThrow(/has no checkout/)
  expect(push(w.db, w.root, plan(w.db, 2), watched([], w.root, 2))).toMatchObject({ outcome: 'refuse' })
})

test('a signal starts the plan the map says it starts', async () => {
  const w = await PUSHED()
  const bot = (score: number): SignalRow => signal(w.db, 'bot_review', 'greptile[bot]', score)
  expect(started(w.db, bot(5))).toBeNull()
  expect(started(w.db, bot(4))).toMatchObject({ template: 'pr_path', plan: 1, step: 4 })
  expect(plan(w.db, 1)).toMatchObject({ step: 4, state: 'running' })
  expect(started(w.db, signal(w.db, 'ci_red', 'ci', null))).toMatchObject({ template: 'pr_path', step: 2 })
  expect(plan(w.db, 1)).toMatchObject({ step: 2, state: 'running' })
  const comms = started(w.db, signal(w.db, 'merge', 'maintainer', null))
  expect(comms).toMatchObject({ template: 'comms', step: 0 })
  expect(plan(w.db, Number(comms?.plan))).toMatchObject({ template: 'comms', state: 'queued' })
  expect(ofKind(w.db, 'filed').map((e) => ({ plan: e.plan, actor: e.actor })))
    .toEqual([{ plan: comms?.plan, actor: 'merge signal' }])
  expect(pipeNamed(w.db, 'comms')?.enabled).toBe(1)
})

test('an outside merge signal replayed files one ship-post plan', async () => {
  const w = await PUSHED()
  const merge = signal(w.db, 'merge', 'maintainer', null)
  expect(started(w.db, merge)).toMatchObject({ template: 'comms' })
  expect(started(w.db, merge)).toBeNull()
  expect(titles(w.db, 'comms')).toEqual(['ship post acme/widget#7'])
  expect(ofKind(w.db, 'filed').map((e) => e.message)).toEqual(['acme/widget#7'])
})

test('a merge signal on an internal plan files nothing', async () => {
  const w = await FRESH()
  internalPlan(w.db, w.root, 2)
  const merge = record(w.db, { repo: 'acme/widget', pr: 7, kind: 'merge', author: 'maintainer', at: new Date().toISOString(),
    external_id: 'merge-7', score: null, plan: 2 })
  expect(merge === null ? 'unrecorded' : started(w.db, merge)).toBeNull()
  expect(titles(w.db, 'comms')).toEqual([])
})

test('answered bot score stops holding', async () => {
  const w = await PUSHED()
  const build = (at: string): void => void runAt(w.db, 1, 2, 'typescript_specialist', at)
  build('2000-01-01 00:00:00')
  signal(w.db, 'bot_review', 'greptile[bot]', 1)
  expect(unanswered(w.db, 1)).toBeDefined()
  build('2999-01-01 00:00:00')
  expect(unanswered(w.db, 1)).toBeUndefined()
})

test('a fork score leaves unanswered; below 5 upstream holds', async () => {
  const w = await PUSHED()
  const bot = (repo: string, score: number): void => void record(w.db, {
    repo, pr: 7, kind: 'bot_review', author: 'greptile', at: new Date(Date.now() + 1000).toISOString(), external_id: repo, score, plan: 1,
  })
  bot('caliperforge/widget', 4)
  expect(unanswered(w.db, 1)).toBeUndefined()
  bot('acme/widget', 4)
  expect(unanswered(w.db, 1)).toBeDefined()
})

test('a low upstream score holds only at its own head', async () => {
  const w = await PUSHED()
  const bot = (head: string | null): void => void record(w.db, {
    repo: 'acme/widget', pr: 7, kind: 'bot_review', author: 'greptile', at: new Date(Date.now() + 1000).toISOString(),
    external_id: String(head), score: 3, plan: 1, head,
  })
  bot('f'.repeat(40))
  expect(unanswered(w.db, 1, SHA)).toBeUndefined()
  expect(unanswered(w.db, 1, 'f'.repeat(40))).toBeDefined()
  expect(unanswered(w.db, 1)).toBeDefined()
  bot(null)
  expect(unanswered(w.db, 1, SHA)).toBeDefined()
})

test('session close writes only proposals; approval makes a row', async () => {
  const w = await AT_BATCH()
  const path = `${w.root}/session.md`
  writeFileSync(path, TRANSCRIPT)
  expect(settled(readFileSync(path, 'utf8')).map((s) => s.class)).toEqual(['ruling', 'work', 'ordering', 'world_fact', 'measurement'])
  expect(close(w.db, path, () => 42)).toHaveLength(5)
  const rows = openProposals(w.db)
  expect(rows.map((r) => r.class)).toEqual(['ruling', 'work', 'ordering', 'world_fact', 'measurement'])
  expect(rows[0]).toMatchObject({ subject: 'push.digest', match_issue_no: 42 })
  expect(rows[0]?.evidence).toBe(`${path}:1`)
  expect(rows[0]?.match_ruling_id).not.toBeNull()

  approveCard(w.db, w.root, 'proposal', Number(rows[0]?.id), 'ceo')
  expect(latest(w.db, 'push.digest')).toEqual({ value: 'approval_matches_head_and_the_hook', issue_no: 42 })
  refuseCard(w.db, w.root, 'proposal', Number(rows[1]?.id), 'not_now', 'ceo')
  expect(openProposals(w.db).map((r) => r.class)).toEqual(['ordering', 'world_fact', 'measurement'])
  expect(approvalsOf(w.db, 'proposal')).toEqual([{ decision: 'approved', reason: null }, { decision: 'refused', reason: 'not_now' }])
  expect(ofKind(w.db, 'signoff')).toMatchObject([{ plan: null, actor: 'ceo', outcome: 'pass' }, { plan: null, actor: 'ceo', outcome: 'refuse' }])
  expect(pointers(w.db, 'signoff')).toEqual([`proposal:${String(rows[0]?.id)}`, `proposal:${String(rows[1]?.id)}`])
})

test('a ruled item proposes nothing; pr body under twenty lines', async () => {
  const w = await AT_BATCH()
  const path = `${w.root}/again.md`
  writeFileSync(path, 'RULING push.digest = approval_matches_branch_head_digest\n')
  expect(close(w.db, path, () => 42)).toEqual([])
  expect(prBody(12, w.root, 1).split('\n').length).toBeLessThanOrEqual(20)
})

/**
 * The lap-1 push left a `pushed` deliverable, so every tick from here polls it.
 * The reader is injected: an open pr with nothing on it, read off no network.
 */
const lap = (w: World) => tick(w.db, w.root, stub(CARRIED), new Date(), () => pr(), watched([], w.root, 1))

test('a rewound lap needs a fresh card, not the first approval', async () => {
  const w = await REROUND()
  expect(plan(w.db, 1).step).toBe(7)
  expect(deliverablesOf(w.db, 1).map((d) => d.state)).toEqual(['built', 'pushed', 'ready'])
  expect(() => { advance(w.db, plan(w.db, 1), 8) }).toThrow(/no ceo approval row/)
  expect(await lap(w)).toEqual([])
  expect(batch(w.db, w.root).map((c) => c.id)).toEqual([1])
  expect(approvedPlan(w.db, plan(w.db, 1))).toBe(false)

  approveCard(w.db, w.root, 'plan', 1, 'ceo')
  expect(approvedPlan(w.db, plan(w.db, 1))).toBe(true)
  expect(approvalsOf(w.db, 'plan')).toHaveLength(2)
  expect(deliverablesOf(w.db, 1).at(-1)?.state).toBe('approved')
  advance(w.db, plan(w.db, 1), 8)
  expect(plan(w.db, 1).step).toBe(8)
})

test('an approved item said again later changes nothing', async () => {
  const w = await AT_BATCH()
  const first = `${w.root}/first.md`
  writeFileSync(first, 'WORK batch.card = show_the_change_and_the_marks\n')
  const made = close(w.db, first, () => 42)
  approveCard(w.db, w.root, 'proposal', Number(made[0]), 'ceo')
  const again = `${w.root}/again-later.md`
  writeFileSync(again, '\n\nWORK batch.card = show_the_change_and_the_marks\n')
  expect(close(w.db, again, () => 42)).toEqual([])
  expect(bySubject(w.db, 'batch.card')).toMatchObject({ state: 'approved', evidence: `${first}:1` })
  expect(openProposals(w.db)).toHaveLength(0)
})

test('review then merge on a later tick is still one escape', async () => {
  const w = await PUSHED()
  const review = { id: 'r9', author: { login: 'maintainer' }, body: 'this is a scope problem', submittedAt: '2026-09-18T08:00:00Z' }
  capture(w.db, () => pr({ reviews: [review] }))
  expect(dispositionsOf(w.db)).toEqual([])
  capture(w.db, () => pr({ reviews: [review], mergedAt: '2026-09-19T09:00:00Z', mergedBy: { login: 'maintainer' } }))
  expect(dispositionsOf(w.db).map(({ kind, defect_class, owner }) => ({ kind, defect_class, owner })))
    .toEqual([{ kind: 'escaped', defect_class: 'scope', owner: 'review' }])
})

function published(w: World, wire: Wire): Outcome {
  push(w.db, w.root, plan(w.db, 1), wire)
  approvePublish(w.db, w.root, 1, 'ceo')
  return push(w.db, w.root, plan(w.db, 1), wire)
}

function signal(db: Db, kind: SignalRow['kind'], author: string, score: number | null): SignalRow {
  const written = record(db, {
    repo: 'acme/widget', pr: 7, kind, author, at: new Date().toISOString(), external_id: `${kind}-${String(score)}-${author}`, score, plan: 1,
  })
  if (written === null) throw new Error(`signal ${kind} by ${author} was already recorded`)
  return written
}
