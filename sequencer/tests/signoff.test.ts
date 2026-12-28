import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { approve as approveBatch } from '../../cli/batch.ts'
import { desk as ghDesk, type Answer, type Desk, type Issue, type Pr, type Seen } from '../../cli/gh.ts'
import { unread } from '../../cli/inbox.ts'
import { approvalsOf, digestOf, signersOf } from '../../store/approvals.ts'
import { eventsOf, logged, ofKind, pointers, type Event } from '../../store/events.ts'
import { keepEscapes } from '../../store/escapes.ts'
import { listed } from '../../store/files.ts'
import { amend, width } from '../../store/lanes.ts'
import { putPlan, rewind, stampHead } from '../../store/plans.ts'
import { flag } from '../../store/precedent-findings.ts'
import { dropSignals, record as signal, type SignalRow } from '../../store/signals.ts'
import { setEvidence } from '../../store/targets.ts'
import { addReview } from '../../store/verdict.ts'
import { approve as approvePublish } from '../card.ts'
import { fold } from '../handled.ts'
import { tick } from '../index.ts'
import { headOf, sent } from '../push.ts'
import { ruled, signoffs, verdict } from '../signoff.ts'
import { unread as unreadCards } from '../unread.ts'
import { UNRUN } from '../triggers.ts'
import { WAIVED } from '../waived.ts'
import { diffOf, drop, git, headSha, OPERATOR, put, SELF, SIGNOFF, srcDir } from '../workspace.ts'
import { TEX } from './bases.ts'
import { approve, CARRIED, internalPlan, once, plan, scored, stub, TYPESCRIPT, watched, world, type World } from './world.ts'

/** Their pull request as the tick reads it, offline: open and quiet. */
const quiet = (): Pr => ({
  number: 7, url: 'https://github.com/acme/widget/pull/7', state: 'OPEN', mergedAt: null, mergedBy: null,
  reviewDecision: null, comments: [], reviews: [], statusCheckRollup: [],
})

/** Their tracker with no open pull request and no sibling naming the issue. */
const none = (): unknown => []

/** An approved outside plan on `files` ticked to step 7, its card ready, built once; `built` is written at step 2 beside src/hello.ts. */
function atBatch(ci: boolean, files: Record<string, string>, built: Record<string, string> = {}): () => Promise<World> {
  return once(async () => {
    const w = world('warm', undefined, files, ci)
    approve(w.db, w.target)
    for (let at = 0; at < 7; at += 1) {
      if (at === 2) {
        writeFileSync(join(srcDir(w.root, 1), 'src/hello.ts'), 'export const hello = (): string => "hey"\n')
        for (const [path, body] of Object.entries(built)) {
          writeFileSync(join(srcDir(w.root, 1), path), body)
          listed(w.db, 1, path)
        }
      }
      await tick(w.db, w.root, stub(CARRIED), undefined, undefined, watched([], w.root, 1))
    }
    expect(plan(w.db, 1).step).toBe(7)
    return w
  })
}

const AT_BATCH = atBatch(true, TYPESCRIPT)
const NO_CI = atBatch(false, TYPESCRIPT)
const TEX_NO_CI = atBatch(false, TEX)

interface Held { title: string; body: string; open: boolean; answer: Answer | null; words: string | null; closing: string | null }

/** The tracker as a map: a test answers a card by setting its label and words. */
function fake(pr: number | null = null, lines: string[] = [], assignees = [OPERATOR]): Desk & { cards: Map<number, Held>; log: string[] } {
  const cards = new Map<number, Held>()
  const log: string[] = []
  const card = (no: number): Held => {
    const held = cards.get(no)
    if (held === undefined) throw new Error(`no card ${String(no)}`)
    return held
  }
  return {
    cards,
    log,
    open: (title, body) => {
      const no = cards.size + 100
      cards.set(no, { title, body, open: true, answer: null, words: null, closing: null })
      log.push(`open ${String(no)}`)
      return { no, url: `https://github.com/${SIGNOFF}/issues/${String(no)}` }
    },
    listed: () => [...cards].filter(([, c]) => c.open)
      .map(([no, c]) => ({ no, url: `https://github.com/${SIGNOFF}/issues/${String(no)}`, title: c.title, body: c.body })),
    seen: (no): Seen => ({ answer: card(no).answer, words: card(no).words, open: card(no).open }),
    unlabel: (no, label) => { log.push(`unlabel ${String(no)} ${label}`); card(no).answer = null },
    close: (no, comment) => { log.push(`close ${String(no)}`); card(no).open = false; card(no).closing = comment },
    rehearsal: () => pr,
    lines: () => lines,
    issue: (): Issue => ({ number: 12, title: 'hello', body: '', state: 'OPEN',
      assignees: assignees.map((login) => ({ login })), comments: [], closedByPullRequestsReferences: [] }),
  }
}

test('the card opens with the fact sheet and its verdict', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  expect(body.startsWith('**Fact sheet**\n\n- Diff: files: ')).toBe(true)
  expect(body.indexOf('\n- Verdict: ')).toBeGreaterThan(-1)
  expect(body.indexOf('\n- Verdict: ')).toBeLessThan(body.indexOf('**widget 12**'))
  expect(eventsOf(w.db, 1, 'card_facts')).toEqual([{ actor: 'signoff', outcome: 'pass', message: 'with fact sheet' }])
})

/** A maintainer branch off upstream main, cut in a worktree so our checkout's head and digest stay put. */
function theirBranch(w: World, name: string, file: string, message: string): void {
  const tree = join(mkdtempSync(join(tmpdir(), 'cf-theirs-')), name)
  git(srcDir(w.root, 1), ['worktree', 'add', '-q', '--detach', tree, 'refs/remotes/upstream/main'])
  mkdirSync(dirname(join(tree, file)), { recursive: true })
  writeFileSync(join(tree, file), 'export const hello = (): string => "yo"\n')
  git(tree, ['add', '-f', file])
  git(tree, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', message])
  git(tree, ['push', '-q', 'upstream', `HEAD:refs/heads/${name}`])
}

test('a maintainer branch on our code leads the card', async () => {
  const w = await AT_BATCH()
  theirBranch(w, 'fix-hello', 'src/hello.ts', 'yo')
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  const tree = 'https://github.com/acme/widget/tree/fix-hello'
  expect(body.split('\n')[0]).toBe(`**Fact sheet**: a maintainer branch works on this code: \`${tree}\` (\`src/hello.ts\`)`)
  expect(body).toContain(`\n- Their work: other functions: \`branch ${tree} touches src/hello.ts\` (open)\n`)
  expect(eventsOf(w.db, 1, 'card_facts')).toEqual([{ actor: 'signoff', outcome: 'pass', message: 'with fact sheet' }])
  expect(body.replace(/```markdown[\s\S]*?\n```\n/, '').replace(/`[^`]*`/g, '')).not.toMatch(/#\d|acme\/widget|github\.com\/acme/)
})

test('a named branch on generated code is listed, not first', async () => {
  const w = await AT_BATCH()
  theirBranch(w, 'table', 'generated/table.ts', 'regenerate for #12')
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  const says = 'branch https://github.com/acme/widget/tree/table names #12'
  expect(body.startsWith('**Fact sheet**\n\n- Diff: files: ')).toBe(true)
  expect(body).toContain(`\n- Their work: named: \`${says}\` (open)\n`)
})

test('a sibling PR with the issue number only bare is not named', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  const sibling = { url: 'https://github.com/acme/gadget/pull/3', title: 't', body: '<img width="12">',
    repository: { nameWithOwner: 'acme/gadget' } }
  signoffs(w.db, w.root, desk, (args) => args[0] === 'search' ? [sibling] : [])
  const body = desk.cards.get(100)?.body ?? ''
  expect(body).toContain('\n- Their work: none: ')
  expect(body).not.toContain('named:')
})

test('the verdict is taste only when every fact is ok', () => {
  const clean = [{ name: 'files', ok: true, says: '1 files' }, { name: 'assigned', ok: true, says: 'assigned to us' }]
  expect(verdict(clean)).toBe('All checks clean; your call is taste only')
  expect(verdict([...clean, { name: 'rails', ok: false, says: 'no verdict' }])).toBe('Open: rails: `no verdict`')
})

test('an open fact is named and its line ends open', async () => {
  const open = { name: 'assigned', ok: false, says: 'assigned to nobody' }
  expect(verdict([{ name: 'files', ok: true, says: '1 files' }, open])).toBe('Open: assigned: `assigned to nobody`')
  const w = await AT_BATCH()
  const desk = fake(null, [], [])
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  expect(body).toMatch(/assigned: `assigned to nobody` \(open\)(;|\n)/)
  expect(body.split('\n').find((l) => l.startsWith('- Verdict: '))).not.toContain('taste only')
})

test('one card per outside plan, linking nothing on their thread', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'opened' }])
  expect(signoffs(w.db, w.root, desk, none)).toEqual([])
  const card = desk.cards.get(100)
  expect(card?.title).toBe('Sign-off: widget 12, hello')
  expect(card?.body).toContain('titled `hello`')
  expect(card?.body).toContain('```markdown\nthe ask asks for it.\n\nadd `hello()`.\n\nCI is green on our fork at this head.\n\nAddresses #12.\n```')
  expect(card?.body).toContain('https://github.com/caliperforge/widget/commit/')
  expect(card?.body).toContain('pre_review pass, review pass, senior_review pass, ready pass')
  const outside = (card?.body ?? '').replace(/```markdown[\s\S]*?\n```\n/, '').replace(/`[^`]*`/g, '')
  expect(outside).not.toMatch(/#\d|acme\/widget|github\.com\/acme/)
  expect(unread(w.root).map((e) => [e.kind, e.ticket])).toEqual([['signoff', 'acme/widget#12']])
})

test('a new pull request card shows the commit it goes out as', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect(desk.cards.get(100)?.body).toContain('Addresses #12.\n```\n\n**The commit it goes out as**\n\n```\nhello\n\nthe ask asks for it.\n```\n\n')
})

/** Their tracker as `none`, with pull request 9's description `body`. */
const described = (body: string): ((args: string[]) => unknown) => (args) => args[1] === 'repos/acme/widget/pulls/9' ? { body } : []

const STALE = '**The pull request description is not pr.md:**'

test('a follow-up card shows no second commit block', async () => {
  const w = await AT_BATCH()
  setEvidence(w.db, w.target, 'https://github.com/acme/widget/pull/9')
  put(w.root, 1, 'pr.md', 'Adds hello.\n')
  const desk = fake()
  signoffs(w.db, w.root, desk, described('Adds hello.'))
  expect(desk.cards.get(100)?.body).toContain('**The commit message the maintainer reads**')
  expect(desk.cards.get(100)?.body).not.toContain('**The commit it goes out as**')
  expect(desk.cards.get(100)?.body).not.toContain(STALE)
})

test('a follow-up card names a live body that is not pr.md', async () => {
  const w = await AT_BATCH()
  setEvidence(w.db, w.target, 'https://github.com/acme/widget/pull/9')
  put(w.root, 1, 'pr.md', 'Adds hello.\n')
  const desk = fake()
  signoffs(w.db, w.root, desk, described('Adds hi.'))
  expect(desk.cards.get(100)?.body).toContain(`\n\`\`\`\n\n${STALE} sending this replaces it with pr.md.\n\n`)
})

test('a new pull request card reads no pull request body', async () => {
  const w = await AT_BATCH()
  put(w.root, 1, 'pr.md', 'Adds hello.\n')
  const reads: string[] = []
  const desk = fake()
  signoffs(w.db, w.root, desk, (args) => { reads.push(args.join(' ')); return [] })
  expect(reads.filter((r) => r.includes('/pulls/'))).toEqual([])
  expect(desk.cards.get(100)?.body).not.toContain(STALE)
})

test('a rehearsal PR card links its files view, not their thread', async () => {
  const w = await AT_BATCH()
  const desk = fake(5)
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  const files = body.indexOf('https://github.com/caliperforge/widget/pull/5/files')
  expect(files).toBeGreaterThan(-1)
  expect(files).toBeLessThan(body.indexOf('https://github.com/caliperforge/widget/commit/'))
  expect(body.replace(/```markdown[\s\S]*?\n```\n/, '').replace(/`[^`]*`/g, '')).not.toMatch(/#\d|acme\/widget|github\.com\/acme/)
})

test('go signs the head shown, closes the card, next tick sends it', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const card = desk.cards.get(100)
  if (card !== undefined) card.answer = 'go'
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'go' }])
  expect(signersOf(w.db, 'plan')[0])
    .toEqual({ who: 'ceo', decision: 'approved', subject_digest: plan(w.db, 1).head_digest })
  expect(eventsOf(w.db, 1, 'signoff')).toMatchObject([{ actor: 'ceo', outcome: 'pass' }])
  expect(card).toMatchObject({ open: false })
  const sent: string[] = []
  await tick(w.db, w.root, stub(CARRIED), undefined, quiet, watched(sent, w.root, 1))
  await tick(w.db, w.root, stub(CARRIED), undefined, quiet, watched(sent, w.root, 1))
  approvePublish(w.db, w.root, 1, 'ceo')
  await tick(w.db, w.root, stub(CARRIED), undefined, quiet, watched(sent, w.root, 1))
  expect(sent).toContain('open acme/widget caliperforge:widget-12-a1')
  expect(signoffs(w.db, w.root, desk, none)).toEqual([])
})

test('go on a card whose lane is full leaves the plan queued', async () => {
  const w = await AT_BATCH()
  width(w.db, 1, 1)
  amend(w.db, 1, { state: 'blocked_on_ceo' })
  putPlan(w.db, { id: 2, pipe_id: 1, target_id: 1, template: 'pr_path', state: 'running', queued_at: '2000-01-01T00:00:00.000Z', step: 2, retries: 0 })
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const card = desk.cards.get(100)
  if (card !== undefined) card.answer = 'go'
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'go' }])
  expect(plan(w.db, 1)).toMatchObject({ step: 7, state: 'queued' })
})

test('no with words sends it back to the builder with them', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const card = desk.cards.get(100)
  if (card !== undefined) { card.answer = 'no'; card.words = 'Call it expiry, not expires.' }
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'no' }])
  expect(plan(w.db, 1)).toMatchObject({ step: 2, state: 'running', head_digest: null })
  expect(readFileSync(join(w.root, '.cf/work/1/refusal.md'), 'utf8')).toContain('Call it expiry, not expires.')
  const brief = readFileSync(join(w.root, '.cf/work/1/issue.md'), 'utf8')
  expect(brief).toContain(`- D3 The CEO's ruling at sign-off (${new Date().toISOString().slice(0, 10)}): Call it expiry, not expires.`)
  expect(brief.split('## Must not break')[1]?.split('## ')[0]).toContain("The CEO's ruling at sign-off")
  expect(approvalsOf(w.db, 'plan')[0])
    .toEqual({ decision: 'refused', reason: 'signoff.no' })
  expect(eventsOf(w.db, 1, 'signoff')).toEqual([{ actor: 'ceo', outcome: 'refuse', message: 'signoff.no' }])
})

test('no with only a line comment carries it to the builder', async () => {
  const w = await AT_BATCH()
  const desk = fake(5, ['src/hello.ts:1 Name it greet.'])
  signoffs(w.db, w.root, desk, none)
  const card = desk.cards.get(100)
  if (card !== undefined) card.answer = 'no'
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'no' }])
  expect(plan(w.db, 1)).toMatchObject({ step: 2, state: 'running' })
  expect(readFileSync(join(w.root, '.cf/work/1/refusal.md'), 'utf8')).toContain('src/hello.ts:1 Name it greet.')
  expect(approvalsOf(w.db, 'plan')[0]?.reason).toBe('signoff.no')
})

test('only the owner\'s comments return, at their original line', () => {
  const read = (args: string[]): unknown => args[1]?.startsWith('repos/') === true && args[1].includes('/pulls/')
    ? [
      { id: 1, commit_id: 'c1', original_commit_id: 'c1', path: 'src/hello.ts', line: 3, original_line: 3, body: 'ship it', user: { login: 'stranger' } },
      { id: 2, commit_id: 'c1', original_commit_id: 'c1', path: 'src/hello.ts', line: null, original_line: 1, body: ' Name it greet. ', user: { login: 'michael-moffett' } },
    ]
    : []
  expect(ghDesk(SIGNOFF, read, () => 'michael-moffett\n').lines('caliperforge/widget', 5)).toEqual(['src/hello.ts:1 Name it greet.'])
})

test('no with words and a line comment sends both, words first', async () => {
  const w = await AT_BATCH()
  const desk = fake(5, ['src/hello.ts:1 Name it greet.'])
  signoffs(w.db, w.root, desk, none)
  const card = desk.cards.get(100)
  if (card !== undefined) { card.answer = 'no'; card.words = 'Call it expiry.' }
  signoffs(w.db, w.root, desk, none)
  expect(readFileSync(join(w.root, '.cf/work/1/refusal.md'), 'utf8')).toContain('Call it expiry.\n\nsrc/hello.ts:1 Name it greet.')
  expect(readFileSync(join(w.root, '.cf/work/1/issue.md'), 'utf8')).toContain('Call it expiry. src/hello.ts:1 Name it greet.')
})

test('the card says a line comment plus no reaches the builder', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect(desk.cards.get(100)?.body)
    .toContain('`no` refuses it: comment on the card or on a line of the diff first and the builder reworks against your words.')
})

test('no alone waits for the coo', async () => {
  const bare = await AT_BATCH()
  const quiet = fake()
  signoffs(bare.db, bare.root, quiet, none)
  const other = quiet.cards.get(100)
  if (other !== undefined) other.answer = 'no'
  signoffs(bare.db, bare.root, quiet, none)
  expect(plan(bare.db, 1)).toMatchObject({ step: 7, state: 'blocked_on_ceo' })
  expect(signoffs(bare.db, bare.root, quiet, none)).toEqual([])
  expect(unread(bare.root).map((e) => e.kind)).toEqual(['signoff', 'asked'])
})

test('talk hands it to the coo and leaves the card open', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const card = desk.cards.get(100)
  if (card !== undefined) card.answer = 'talk'
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'talk' }])
  expect(desk.log).toEqual(['open 100', 'unlabel 100 talk'])
  expect(card).toMatchObject({ open: true })
  expect(unread(w.root).at(-1)).toMatchObject({ kind: 'asked' })
  expect(signoffs(w.db, w.root, desk, none)).toEqual([])
})

test('a new head swaps the card; a job sent back closes its card', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  put(w.root, 1, 'signoff', `100 ${'f'.repeat(64)} https://github.com/${SIGNOFF}/issues/100\n`)
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'superseded' }, { plan: 1, card: 101, did: 'opened' }])
  expect(desk.cards.get(100)?.closing).toMatch(/^Superseded/)
  rewind(w.db, 1, 4)
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 101, did: 'withdrawn' }])
  expect(desk.cards.get(101)?.closing).toMatch(/^Withdrawn/)
})

/** A card on the desk at `digest` that the kept file does not name. */
function stray(desk: ReturnType<typeof fake>, no: number, digest: string, answer: Answer | null = null): void {
  desk.cards.set(no, { title: 'Sign-off: widget 12, hello', body: `go\n\n<sub>plan 1, head x, digest ${digest.slice(0, 12)}</sub>\n`,
    open: true, answer, words: null, closing: null })
}

const signoffFile = (w: World): string => readFileSync(join(w.root, '.cf/work/1/signoff'), 'utf8')

test('an open card at this digest is adopted, not filed again', async () => {
  const w = await AT_BATCH()
  drop(w.root, 1, 'signoff')
  const digest = plan(w.db, 1).head_digest ?? ''
  const desk = fake()
  stray(desk, 70, digest)
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 70, did: 'adopted' }])
  expect(desk.log).toEqual([])
  expect(signoffFile(w)).toBe(`70 ${digest} https://github.com/${SIGNOFF}/issues/70\n`)
  expect(eventsOf(w.db, 1, 'card_adopted')).toEqual([{ actor: 'signoff', outcome: 'refuse', message: `#70 already open at ${digest.slice(0, 12)}` }])
})

test('a card a failed create made is opened, not filed again', async () => {
  const w = await AT_BATCH()
  drop(w.root, 1, 'signoff')
  const digest = plan(w.db, 1).head_digest ?? ''
  const desk = fake()
  const [open, listed] = [desk.open, desk.listed]
  let [failing, hidden] = [true, true]
  desk.open = (title, body) => {
    const made = open(title, body)
    if (failing) { failing = false; throw Object.assign(new Error('Command failed: gh issue create'), { stderr: 'HTTP 502\n' }) }
    return made
  }
  desk.listed = () => listed().filter((c) => !hidden || c.no !== 100)
  const now = new Date()
  expect([signoffs(w.db, w.root, desk, none, now), signoffs(w.db, w.root, desk, none, now)]).toEqual([[], []])
  hidden = false
  expect(signoffs(w.db, w.root, desk, none, now)).toEqual([{ plan: 1, card: 100, did: 'opened' }])
  expect(desk.log).toEqual(['open 100'])
  expect(signoffFile(w)).toBe(`100 ${digest} https://github.com/${SIGNOFF}/issues/100\n`)
  expect(eventsOf(w.db, 1, 'card_adopted')).toEqual([])
  drop(w.root, 1, 'signoff')
  put(w.root, 1, 'signoff.filing', `${digest} ${now.toISOString()}\n`)
  hidden = true
  expect(signoffs(w.db, w.root, desk, none, new Date(now.getTime() + 10 * 60_000))).toEqual([{ plan: 1, card: 101, did: 'opened' }])
})

test('a card filed then unread is never filed twice', async () => {
  const w = await AT_BATCH()
  drop(w.root, 1, 'signoff')
  const dotGit = join(srcDir(w.root, 1), '.git')
  const desk = fake()
  const [open, listed] = [desk.open, desk.listed]
  desk.open = (title, body) => {
    const made = open(title, body)
    renameSync(dotGit, `${dotGit}.off`)
    return made
  }
  const now = new Date()
  signoffs(w.db, w.root, desk, none, now)
  renameSync(`${dotGit}.off`, dotGit)
  let failing = true
  blipping(desk, 100, () => failing)
  desk.listed = () => listed().filter((c) => c.no !== 100)
  expect(signoffs(w.db, w.root, desk, none, new Date(now.getTime() + 10 * 60_000))).toEqual([])
  failing = false
  expect(signoffs(w.db, w.root, desk, none, new Date(now.getTime() + 10 * 60_000))).toEqual([])
  expect(desk.log).toEqual(['open 100'])
  expect(signoffFile(w)).toMatch(/^100 /)
  expect(pointers(w.db, 'signoff_unread')).toEqual(['100'])
})

test('a read that fails before the card is filed files none', async () => {
  const w = await AT_BATCH()
  drop(w.root, 1, 'signoff')
  const dotGit = join(srcDir(w.root, 1), '.git')
  const desk = fake()
  const rehearsal = desk.rehearsal
  desk.rehearsal = (fork, branch) => {
    if (existsSync(dotGit)) renameSync(dotGit, `${dotGit}.off`)
    return rehearsal(fork, branch)
  }
  expect(signoffs(w.db, w.root, desk, none)).toEqual([])
  renameSync(`${dotGit}.off`, dotGit)
  expect(desk.log).toEqual([])
  expect(existsSync(join(w.root, '.cf/work/1/signoff.filing'))).toBe(false)
  expect(eventsOf(w.db, 1, 'signoff_unread')).toHaveLength(1)
})

test('an open card at another digest is superseded, not adopted', async () => {
  const w = await AT_BATCH()
  const old = 'f'.repeat(64)
  const desk = fake()
  stray(desk, 70, old)
  stray(desk, 71, old)
  put(w.root, 1, 'signoff', `71 ${old} https://github.com/${SIGNOFF}/issues/71\n`)
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 71, did: 'superseded' }, { plan: 1, card: 102, did: 'opened' }])
  expect(desk.log).toEqual(['close 71', 'open 102'])
  expect(eventsOf(w.db, 1, 'card_adopted')).toEqual([])
})

/** The kept card shut at this digest, another open beside it with `answer`. */
async function shutKept(answer: Answer | null): Promise<{ w: World; desk: ReturnType<typeof fake> }> {
  const w = await AT_BATCH()
  const digest = plan(w.db, 1).head_digest ?? ''
  put(w.root, 1, 'signoff', `71 ${digest} https://github.com/${SIGNOFF}/issues/71 shut\n`)
  const desk = fake()
  stray(desk, 70, digest, answer)
  return { w, desk }
}

test('go on an open card beside a shut kept card signs it', async () => {
  const { w, desk } = await shutKept('go')
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 70, did: 'go' }])
  expect(signersOf(w.db, 'plan')[0]).toEqual({ who: 'ceo', decision: 'approved', subject_digest: plan(w.db, 1).head_digest })
  expect(desk.log).toEqual(['close 70'])
  const talk = await shutKept('talk')
  expect(signoffs(talk.w.db, talk.w.root, talk.desk, none)).toEqual([{ plan: 1, card: 70, did: 'talk' }])
  expect(signoffFile(talk.w).split(' ')[0]).toBe('70')
})

test('an unlabelled card beside a shut kept card is left alone', async () => {
  const { w, desk } = await shutKept(null)
  const before = signoffFile(w)
  expect(signoffs(w.db, w.root, desk, none)).toEqual([])
  expect(signoffFile(w)).toBe(before)
  expect(desk.log).toEqual([])
})

test('a card signed at the terminal closes as signed', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  approveBatch(w.db, w.root, 'plan', 1, 'ceo')
  await tick(w.db, w.root, stub(CARRIED), undefined, quiet, watched([], w.root, 1))
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'withdrawn' }])
  expect(desk.cards.get(100)?.closing).toMatch(/^Signed at the terminal/)
})

test('only a label the gh credential owner set is an answer', () => {
  const read = (args: string[]): unknown => args[0] === 'issue'
    ? { state: 'OPEN', labels: [{ name: 'go' }, { name: 'talk' }],
      comments: [{ author: { login: 'stranger' }, body: 'ship it' }, { author: { login: 'michael-moffett' }, body: 'one question' }] }
    : [
      { event: 'labeled', actor: { login: 'michael-moffett' }, label: { name: 'talk' } },
      { event: 'labeled', actor: { login: 'stranger' }, label: { name: 'go' } },
    ]
  const seen = ghDesk('caliperforge/caliperforge', read, () => 'michael-moffett\n').seen(5)
  expect(seen).toEqual({ answer: 'talk', words: 'one question', open: true })
})

test('the card names every workflow and says green only of what is', async () => {
  const w = await AT_BATCH()
  put(w.root, 1, 'ci.json', JSON.stringify([
    { workflow: 'Ruby', status: 'completed', conclusion: 'success', gates: true },
    { workflow: 'Python', status: 'completed', conclusion: 'failure', gates: false },
  ]))
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  expect(body).toContain('but 1 of their workflows is not green')
  expect(body).toContain('- Their CI on our fork: Ruby green; also ran, not judged on: Python red')
})

test('a workflow also red on base says so, with its job and step', async () => {
  const w = await AT_BATCH()
  put(w.root, 1, 'ci.json', JSON.stringify([
    { workflow: 'Validate', status: 'completed', conclusion: 'failure', gates: true, base: ['validate: Install'] },
  ]))
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect(desk.cards.get(100)?.body).toContain('- Their CI on our fork: Validate red on the base too (validate: Install)')
})

test('a repo with no CI says what checked it instead', async () => {
  const w = await NO_CI()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  expect(body).toContain('\n- this repo has no CI; checked with: none\n')
  expect(body).not.toContain('Their CI')
  expect(body).toContain('\nWaiting on you. The four gates passed.\n')
})

test('a branch no fork workflow runs says local checks stand', async () => {
  const w = await TEX_NO_CI()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  expect(body).toContain(`\n- ${UNRUN}; checked with: `)
  expect(body).not.toContain('this repo has no CI')
})

test('a ruling adds a D row and Must not break line, or a section', () => {
  const brief = '# t\n\n## Cases\n\n- D1 a\n- D2 b\n\n## Must not break\n\n- c\n\n## Files\n\n- `a/b.ts`\n'
  expect(ruled(brief, 'Only\nthe number.', '2026-09-21')).toBe('# t\n\n## Cases\n\n- D1 a\n- D2 b\n'
    + "- D3 The CEO's ruling at sign-off (2026-09-21): Only the number.\n\n## Must not break\n\n- c\n"
    + "- The CEO's ruling at sign-off (2026-09-21): Only the number.\n\n## Files\n\n- `a/b.ts`\n")
  expect(ruled('# t\n\nfree text\n', 'x', '2026-09-21')).toBe("# t\n\nfree text\n\n## The CEO's rulings\n\n- D1 The CEO's ruling at sign-off (2026-09-21): x\n")
})

/** Hand-written PR text can leave out files the build changed. */
test('the card names a changed file the prewritten PR text omits', async () => {
  const bodyWith = async (pr: string): Promise<string> => {
    const w = await AT_BATCH()
    put(w.root, 1, 'pr.md', pr)
    const desk = fake()
    signoffs(w.db, w.root, desk, none)
    return desk.cards.get(100)?.body ?? ''
  }
  expect(await bodyWith('Says hey.\n')).toContain('**Not in the PR text:** `src/hello.ts`')
  expect(await bodyWith('`hello.ts` says hey.\n')).not.toContain('Not in the PR text')
})

test('the card names each rework round\'s review mode, else none', async () => {
  const w = await AT_BATCH()
  const plain = fake()
  signoffs(w.db, w.root, plain, none)
  expect(plain.cards.get(100)?.body).not.toContain('Review mode:')

  put(w.root, 1, 'step-4.mode', 'full: src/parse.ts is not in the passed diff\n')
  put(w.root, 1, 'step-5.mode', 'skipped: 1 delta lines, comments and docs only\n')
  drop(w.root, 1, 'signoff')
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect(desk.cards.get(100)?.body).toContain('- Gates: pre_review pass, review pass, senior_review pass, ready pass\n'
    + '- Review mode: review full: src/parse.ts is not in the passed diff; senior_review skipped: 1 delta lines, comments and docs only\n')
})

test('the card lists a waived rail after Gates, else no line', async () => {
  const w = await AT_BATCH()
  const plain = fake()
  signoffs(w.db, w.root, plain, none)
  expect(plain.cards.get(100)?.body).not.toContain('Waived rails:')

  const head = digestOf(diffOf(w.root, 1))
  put(w.root, 1, 'rails.waived', `${head} checks coo https://x/run/1 clippy on untouched upstream code\n`)
  drop(w.root, 1, 'signoff')
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect(desk.cards.get(100)?.body).toContain('- Gates: pre_review pass, review pass, senior_review pass, ready pass\n'
    + `- Waived rails: checks waived at ${head.slice(0, 12)} by coo: clippy on untouched upstream code (evidence https://x/run/1)\n`)
})

test('the card shows each live run at its head, none at another', async () => {
  const w = await AT_BATCH()
  const runs = [{ test: 'a.test.ts', ok: true, command: 'a', log: '/x/a.log' }, { test: 'b.test.ts', ok: false, command: 'b', log: '/x/b.log' }]
  put(w.root, 1, 'live.json', JSON.stringify({ sha: headSha(srcDir(w.root, 1)), runs }))
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  const at = body.indexOf('- Live test: pass `a`, log `/x/a.log`\n- Live test: FAILED `b`, log `/x/b.log`\n')
  expect(at).toBeGreaterThan(body.indexOf('\n- Gates: '))
  expect(body.indexOf('\n- Gates: ')).toBeGreaterThan(-1)

  put(w.root, 1, 'live.json', JSON.stringify({ sha: 'f'.repeat(40), runs }))
  drop(w.root, 1, 'signoff')
  const other = fake()
  signoffs(w.db, w.root, other, none)
  expect(other.cards.get(100)?.body).not.toContain('- Live test:')
  drop(w.root, 1, 'live.json')
})

const [KEPT, CHANGED] = ['https://github.com/acme/widget/pull/3', 'https://github.com/acme/widget/issues/9']

function senior(w: World, id: number): void {
  addReview(w.db, 'senior_review', 5, id, { outcome: 'pass', subject_digest: 'd'.repeat(64), spans: [], origin_kind: null, origin_ref: null,
    defect_class: null, message: `passes\n- ${KEPT} | kept\n- ${CHANGED} | changed: the issue asks for it` }, 0, 0, null)
}

test('the card counts precedents and codes the changed url', async () => {
  const w = await AT_BATCH()
  senior(w, 1)
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  const body = desk.cards.get(100)?.body ?? ''
  const line = body.split('\n').find((l) => l.startsWith('- precedents:'))
  expect(line).toBe(`- precedents: 2 checked, 1 changed: \`${CHANGED}\``)
  expect(line).not.toContain(KEPT)
  expect(body.replace(/```markdown[\s\S]*?\n```\n/, '').replace(/`[^`]*`/g, '')).not.toMatch(/#\d|acme\/widget|github\.com\/acme/)
})

test('a senior verdict with no answer line adds no precedents', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect((desk.cards.get(100)?.body ?? '').split('\n').some((l) => l.startsWith('- precedents:'))).toBe(false)
})

test('an internal plan gets no card, so no precedents line', async () => {
  const w = await AT_BATCH()
  internalPlan(w.db, w.root, 2)
  senior(w, 2)
  const desk = fake()
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 100, did: 'opened' }])
  expect([...desk.cards.values()].filter((c) => c.title.includes('internal plan') || c.body.includes('<sub>plan 2,'))).toEqual([])
})

test('the card shows Greptile\'s score, a skip, or none', async () => {
  const w = await AT_BATCH()
  dropSignals(w.db)
  const unscored = fake()
  signoffs(w.db, w.root, unscored, none)
  expect(unscored.cards.get(100)?.body).toContain('- Greptile on our fork: no score at this head; ready went on after 45 ticks without one\n')

  put(w.root, 1, 'greptile.skipped', `${headSha(srcDir(w.root, 1))} monthly quota spent (50/50)\n`)
  drop(w.root, 1, 'signoff')
  const skipped = fake()
  signoffs(w.db, w.root, skipped, none)
  expect(skipped.cards.get(100)?.body).toContain('- Greptile on our fork: skipped: monthly quota spent (50/50)\n')

  drop(w.root, 1, 'greptile.skipped')
  put(w.root, 1, WAIVED, `${headSha(srcDir(w.root, 1))} coo fork silent since 10-27\n`)
  drop(w.root, 1, 'signoff')
  const waiver = fake()
  signoffs(w.db, w.root, waiver, none)
  expect(waiver.cards.get(100)?.body)
    .toContain(`- Greptile on our fork: waived at ${headSha(srcDir(w.root, 1)).slice(0, 12)} by coo: fork silent since 10-27\n`)

  scored(w.root, 1, 4, 'Confidence Score: 4/5')
  drop(w.root, 1, 'signoff')
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  expect(desk.cards.get(100)?.body).toContain('- Greptile on our fork: 4/5 at this head\n')
})

const BLOCK = `Decide: may the fix for #12 go upstream?
Options: (a) send it: the maintainer sees it; (b) hold it: the plan waits
Recommend: (a), the diff is signed off
If no answer by 2026-09-28 09:00: the plan stays held`

async function bodyAfter(...asks: [Event['outcome'], string][]): Promise<string> {
  const w = await AT_BATCH()
  for (const [outcome, block] of asks) {
    logged(w.db, { plan: 1, kind: 'director', actor: 'director', outcome, message: `ask_ceo: why\n\n${block}`, pointer: null, run: null })
  }
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  return desk.cards.get(100)?.body ?? ''
}

test('the card shows the decision block as written', async () => {
  const body = await bodyAfter(['needs_coo', BLOCK])
  expect(body).toContain(`**The decision asked of you**\n\n\`\`\`\n${BLOCK}\n\`\`\`\n\n**Answer with one label.**`)
  expect(body.replace(/```markdown[\s\S]*?\n```\n/, '').replace(/`[^`]*`/g, '')).not.toMatch(/#\d|acme\/widget|github\.com\/acme/)
})

test('a plan with no director event shows no decision', async () => {
  const body = await bodyAfter()
  expect(body).not.toContain('Decide:')
  expect(body).not.toContain('The decision asked of you')
})

test('an invalid or superseded block stays off the card', async () => {
  expect(await bodyAfter(['needs_coo', BLOCK.replace('upstream?', 'upstream')])).not.toContain('Decide:')
  expect(await bodyAfter(['needs_coo', BLOCK], ['pass', BLOCK])).not.toContain('Decide:')
})

function ask(w: World, kind: SignalRow['kind'], body: string, at = new Date().toISOString(), repo = 'acme/widget'): number {
  return signal(w.db, { repo, pr: 7, kind, author: 'maintainer', at, external_id: `${repo}:${kind}:${body.replace(/\s/g, '_')}`,
    score: kind === 'bot_review' ? 4 : null, plan: 1, body })?.id ?? 0
}

const answered = (rows: [number, string][]): string =>
  CARRIED.replace(/---\n$/, `${rows.map(([id, pointer]) => `  - id: R${String(id)}\n    status: done\n    pointer: '${pointer}'\n`).join('')}---\n`)

function cardWith(w: World, handback: string): string {
  put(w.root, 1, 'step-2.handback.md', handback)
  drop(w.root, 1, 'signoff')
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  return desk.cards.get(100)?.body ?? ''
}

test('the card lists each reviewer ask with its pointer', async () => {
  const w = await AT_BATCH()
  const [a, b] = [ask(w, 'review', 'Name it greet.'), ask(w, 'comment', 'Add a test\nfor it.')]
  const body = cardWith(w, answered([[a, 'src/hello.ts:1'], [b, 'src/hello.test.ts:4']]))
  expect(body).toContain(`**Reviewer asks since the last push**\n\n- \`R${String(a)}\` maintainer: \`Name it greet.\` — done at \`src/hello.ts:1\`\n`
    + `- \`R${String(b)}\` maintainer: \`Add a test for it.\` — done at \`src/hello.test.ts:4\`\n\n`)
  expect(body.replace(/```markdown[\s\S]*?\n```\n/, '').replace(/`[^`]*`/g, '')).not.toMatch(/#\d|acme\/widget|github\.com\/acme/)
})

test('an ask with no row or no pointer ends open', async () => {
  const w = await AT_BATCH()
  const [a, b] = [ask(w, 'review', 'Name it greet.'), ask(w, 'comment', 'Add a test.')]
  const body = cardWith(w, answered([[a, 'src/hello.ts:1']]))
  expect(body).toContain(`- \`R${String(a)}\` maintainer: \`Name it greet.\` — done at \`src/hello.ts:1\`\n`)
  expect(body).toContain(`- \`R${String(b)}\` maintainer: \`Add a test.\` — open\n`)
  expect(cardWith(w, answered([[a, ' '], [b, 'src/hello.ts:1']]))).toContain(`- \`R${String(a)}\` maintainer: \`Name it greet.\` — open\n`)
  const broken = cardWith(w, 'built\n\n---\ndone: [\n---\n')
  expect(broken.startsWith('**Fact sheet**')).toBe(true)
  expect(broken.split('\n').filter((l) => l.startsWith('- `R')).map((l) => l.endsWith('— open'))).toEqual([true, true])
})

test('only asks on their PR since the last push show', async () => {
  const w = await AT_BATCH()
  const now = Date.now()
  ask(w, 'review', 'Before the push.', new Date(now - 120_000).toISOString())
  logged(w.db, { plan: 1, kind: 'push', actor: 'push', outcome: 'pass', message: 'pushed', pointer: null, run: null }, new Date(now - 60_000).toISOString())
  const late = ask(w, 'comment', 'After the push.')
  ask(w, 'review', 'On the fork.', undefined, 'caliperforge/widget')
  for (const kind of ['bot_review', 'ci_red', 'merge'] as const) ask(w, kind, `A ${kind}.`)
  ask(w, 'review', ' \n ')
  const body = cardWith(w, CARRIED)
  expect(body.split('\n').filter((l) => l.startsWith('- `R'))).toEqual([`- \`R${String(late)}\` maintainer: \`After the push.\` — open`])
})

/** The single fork pass asked at the card's head, read off the -next tip `tips` lists for it. */
function askedAt(w: World, tips?: string): string {
  const head = headSha(srcDir(w.root, 1))
  put(w.root, 1, 'greptile.asked', `${head} 2026-11-01T00:00:00.000Z\n`)
  if (tips !== undefined) put(w.root, 1, 'next.tips', `${tips} ${head}\n`)
  return head
}

test('a tip holding .greptile/rules.md says mirrored', async () => {
  const w = await AT_BATCH()
  const tree = join(mkdtempSync(join(tmpdir(), 'cf-mirror-')), 'tip')
  git(srcDir(w.root, 1), ['worktree', 'add', '-q', '--detach', tree, 'HEAD'])
  mkdirSync(join(tree, '.greptile'))
  writeFileSync(join(tree, '.greptile/rules.md'), 'their rules\n')
  git(tree, ['add', '-f', '.greptile/rules.md'])
  git(tree, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'mirror'])
  askedAt(w, headSha(tree))
  const body = cardWith(w, CARRIED)
  expect(body).toContain('- Greptile on our fork: 5/5 at this head\n- Greptile config: mirrored\n')
  expect(body).not.toContain('- Greptile rules:')
})

test('a tip carrying greptile.json says generic', async () => {
  const w = await AT_BATCH()
  askedAt(w)
  const body = cardWith(w, CARRIED)
  expect(body).toContain('\n- Greptile config: generic\n')
  expect(body).not.toContain('P2s carried')
})

test('no ask and a quota skip says skipped: quota', async () => {
  const w = await AT_BATCH()
  dropSignals(w.db)
  drop(w.root, 1, 'greptile.asked')
  put(w.root, 1, 'greptile.skipped', `${headSha(srcDir(w.root, 1))} monthly quota spent (50/50)\n`)
  const body = cardWith(w, CARRIED)
  expect(body).toContain('- Greptile on our fork: skipped: monthly quota spent (50/50)\n- Greptile config: skipped: quota\n')
  expect(body).not.toContain('- Greptile rules:')
})

test('a generic tip shows its rule counts by source', async () => {
  const w = await AT_BATCH()
  const url = 'https://github.com/acme/widget/pull/3#discussion_r1'
  flag(w.db, 'acme/widget', 3, ['f', 'g'].map((finding) => ({ finding, area: 'src/hello.ts:1', acted_on: 'fixed' as const, source: url })))
  keepEscapes(w.db, 'acme/widget', 3, 1, [{ area: 'src/hello.ts', line: 1, author: 'm', role: 'maintainer', text: 'too wide', url }])
  drop(w.root, 1, 'next.tips')
  sent(w.db, w.root, plan(w.db, 1), 'acme/widget', watched([], w.root, 1))
  askedAt(w)
  expect(cardWith(w, CARRIED))
    .toContain('- Greptile config: generic\n- Greptile rules: escapes 1, their reviewer 2, maintainer decisions 0, ours 0\n')
})

test('a tip with no recorded counts shows no rules line', async () => {
  const w = await AT_BATCH()
  drop(w.root, 1, 'next.rules')
  askedAt(w)
  expect(cardWith(w, CARRIED)).not.toContain('- Greptile rules:')
})

test('only open and accepted P2s are carried', async () => {
  const w = await AT_BATCH()
  const head = askedAt(w)
  const p = (n: number): string => `<img alt="P${String(n)}" src="https://greptile.com/p${String(n)}.svg">`
  put(w.root, 1, `findings-${head}.md`, `- G1 src/hello.ts:1 ${p(2)} open\n- G2 src/hello.ts:2 ${p(2)} accepted\n`
    + `- G3 src/hello.ts:3 ${p(2)} overruled\n- G4 src/hello.ts:4 ${p(2)} fixed\n- G5 src/hello.ts:5 ${p(1)} severe\n`)
  put(w.root, 1, 'rulings.md', `accepted:\n  head: ${head.slice(0, 12)}\n  ids: G2\n  reason: recorded upstream\n\nG3 overruled: src/hello.ts:1 refuses it\n`)
  const fixed = CARRIED.replace(/---\n$/, '  - id: G4\n    status: done\n    pointer: src/hello.ts:1\n---\n')
  expect(cardWith(w, fixed).split('\n').filter((l) => l.startsWith('- P2s carried'))).toEqual([
    '- P2s carried to the maintainer: G1 `src/hello.ts:1`: `open`; G2 `src/hello.ts:2`: `accepted: recorded upstream`'])
  put(w.root, 1, `findings-${head}.md`, `- G3 src/hello.ts:3 ${p(2)} overruled\n- G4 src/hello.ts:4 ${p(2)} fixed\n- G5 src/hello.ts:5 ${p(1)} severe\n`)
  expect(cardWith(w, fixed)).not.toContain('P2s carried')
})

test('the card lists each bot finding and how it was handled', async () => {
  const w = await AT_BATCH()
  const src = srcDir(w.root, 1)
  const [head, before] = [headSha(src), git(src, ['rev-parse', 'HEAD~1']).trim()]
  const side = git(src, ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit-tree', 'HEAD^{tree}', '-p', before, '-m', 'side']).trim()
  put(w.root, 1, `findings-${before}.md`, '- G1 src/hello.ts:1 fixed\n- G2 src/hello.ts:2 overruled\n- G3 src/hello.ts:3 neither\n')
  put(w.root, 1, `findings-${side}.md`, '- G4 src/hello.ts:4 elsewhere\n')
  put(w.root, 1, 'rulings.md', 'G2 overruled: src/hello.ts:1 refuses it\n')
  fold(w.root, 1, CARRIED.replace(/---\n$/, '  - id: G1\n    status: done\n    pointer: src/hello.ts:1\n---\n'))
  fold(w.root, 1, CARRIED)
  const fix = git(src, ['log', '-1', '--format=%H', `${before}..${head}`, '--', 'src/hello.ts']).trim().slice(0, 12)
  expect(cardWith(w, CARRIED)).toContain(`**Bot findings on the pull request**\n\n- \`G1\` \`src/hello.ts:1 fixed\` — \`fixed in ${fix} at src/hello.ts:1\`\n`
    + '- `G2` `src/hello.ts:2 overruled` — `G2 overruled: src/hello.ts:1 refuses it`\n- `G3` `src/hello.ts:3 neither` — open\n\n')
})

test('a card opened over an open finding logs open_findings', async () => {
  const w = await AT_BATCH()
  const { dir, sha } = headOf(w.root, 1)
  put(w.root, 1, `findings-${git(dir, ['rev-parse', `${sha}^{tree}`]).trim()}.md`, '- B1 P2 src/hello.ts:1 the name is lost\n')
  const logs = (handback: string): unknown[] => {
    const before = eventsOf(w.db, 1, 'open_findings').length
    cardWith(w, handback)
    return eventsOf(w.db, 1, 'open_findings').slice(before)
  }
  expect(logs(CARRIED.replace('- F1 fixed: hello takes a name\n', '$&- B1 fixed: src/hello.ts:1 hello keeps the name\n'))).toEqual([])
  expect(logs(CARRIED)).toEqual([{ actor: 'signoff', outcome: 'refuse', message: 'B1' }])
})

test('the card lists each ruled finding with its reason', async () => {
  const w = await AT_BATCH()
  const { dir, sha } = headOf(w.root, 1)
  put(w.root, 1, `findings-${git(dir, ['rev-parse', `${sha}^{tree}`]).trim()}.md`, '- B2 P3 src/hello.ts:2 a nit\n')
  expect(cardWith(w, CARRIED)).not.toContain('**Ruled findings**')
  put(w.root, 1, 'rulings.md', 'B2 overruled: the maintainer does not hold to it\n')
  expect(cardWith(w, CARRIED)).toContain('**Ruled findings**\n\n- `B2` `B2 overruled: the maintainer does not hold to it`\n\n')
})

const SKIPPING = atBatch(true, TYPESCRIPT, { 'src/hello.test.ts': "console.log('skipping: KMS_KEY is not set')\n", 'src/plain.test.ts': 'export {}\n' })

test('a skipping test file is an open skipped fact, not tested', async () => {
  const w = await SKIPPING()
  const body = cardWith(w, CARRIED)
  const tests = body.split('\n').find((l) => l.startsWith('- Tests: ')) ?? ''
  expect(tests).toMatch(/; tested in: `src\/plain\.test\.ts`; skipped: `src\/hello\.test\.ts: needs live credentials, not run` \(open\)$/)
  expect(body).not.toContain('All checks clean')
  expect(eventsOf(w.db, 1, 'skipped_tests')).toEqual([{ actor: 'signoff', outcome: 'refuse', message: 'src/hello.test.ts' }])
})

test('a card with no skipping test file logs no skipped_tests', async () => {
  const w = await AT_BATCH()
  cardWith(w, CARRIED)
  expect(eventsOf(w.db, 1, 'skipped_tests')).toEqual([])
})

/** The cards carry unposted PR text and sign-off answers, so they live apart from our public repo. */
test('the cards live on the private sign-off repo, not ours', () => {
  expect(SIGNOFF).toBe('caliperforge/signoff')
  expect(SIGNOFF).not.toBe(SELF)
})

/** `seen` throws a gh failure for `no` while `failing()` holds. */
function blipping(desk: ReturnType<typeof fake>, no: number, failing: () => boolean): void {
  const seen = desk.seen
  desk.seen = (n) => {
    if (n === no && failing()) throw Object.assign(new Error('Command failed: gh issue view'), { stderr: 'HTTP 502\n' })
    return seen(n)
  }
}

test('a card that cannot be read leaves the next card read', async () => {
  const w = await AT_BATCH()
  const digest = plan(w.db, 1).head_digest ?? ''
  cpSync(join(w.root, '.cf/work/1'), join(w.root, '.cf/work/2'), { recursive: true })
  putPlan(w.db, { id: 2, pipe_id: 1, target_id: 1, template: 'pr_path', state: 'queued', queued_at: '2000-01-01T00:00:00.000Z', step: 7, retries: 0 })
  stampHead(w.db, 2, digest)
  for (const [id, no] of [[2, 100], [1, 101]] as const) put(w.root, id, 'signoff', `${String(no)} ${digest} https://github.com/${SIGNOFF}/issues/${String(no)}\n`)
  const desk = fake()
  stray(desk, 100, digest)
  stray(desk, 101, digest, 'go')
  blipping(desk, 100, () => true)
  const before = readFileSync(join(w.root, '.cf/work/2/signoff'), 'utf8')
  expect(signoffs(w.db, w.root, desk, none)).toEqual([{ plan: 1, card: 101, did: 'go' }])
  expect(signersOf(w.db, 'plan')[0]).toEqual({ who: 'ceo', decision: 'approved', subject_digest: digest })
  expect(readFileSync(join(w.root, '.cf/work/2/signoff'), 'utf8')).toBe(before)
  expect(desk.log).toEqual(['close 101'])
})

test('a spell of unread ticks logs once; a good read ends it', async () => {
  const w = await AT_BATCH()
  const desk = fake()
  signoffs(w.db, w.root, desk, none)
  let failing = true
  blipping(desk, 100, () => failing)
  for (let at = 0; at < 3; at += 1) expect(signoffs(w.db, w.root, desk, none)).toEqual([])
  expect(eventsOf(w.db, 1, 'signoff_unread')).toEqual([{ actor: 'signoff', outcome: 'refuse', message: 'HTTP 502' }])
  expect(pointers(w.db, 'signoff_unread')).toEqual(['100'])
  failing = false
  signoffs(w.db, w.root, desk, none)
  failing = true
  signoffs(w.db, w.root, desk, none)
  expect(pointers(w.db, 'signoff_unread')).toEqual(['100', '100'])
})

test('a spell of outer failures logs one plan-null event', async () => {
  const w = await AT_BATCH()
  const outer = (fails: boolean): unknown[] => unreadCards(w.db, w.root, null, () => {
    if (fails) throw new Error('HTTP 502')
    return []
  }, (error) => ({ actor: 'cf', message: String(error), pointer: null }))
  const logs = (): unknown[] => ofKind(w.db, 'signoff_unread').filter((e) => e.plan === null)
  expect([outer(true), outer(true)]).toEqual([[], []])
  expect(logs()).toEqual([{ plan: null, kind: 'signoff_unread', actor: 'cf', outcome: 'refuse', message: 'Error: HTTP 502' }])
  outer(false)
  outer(true)
  expect(logs()).toHaveLength(2)
})
