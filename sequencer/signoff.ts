import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import { parse } from '../rails/diff.ts'
import { approve, batch, refuse, type Card } from '../cli/batch.ts'
import { bodyOf, prNumber, type Answer, type Desk, type Read, type Seen } from '../cli/gh.ts'
import { notify, record, type Event, type Kind } from '../cli/inbox.ts'
import { planSigned } from '../store/approvals.ts'
import { decision } from '../store/ask.ts'
import { logged, ofKind } from '../store/events.ts'
import { ciFacts, diffFacts, facts, greptileFacts, ruleFacts, testFacts, type Fact } from '../store/facts.ts'
import type { Db } from '../store/index.ts'
import { allPlans, needsCeo, planById, resume, rewind } from '../store/plans.ts'
import { pushTarget } from '../store/ready.ts'
import { clear } from '../store/refusals.ts'
import { reviewSince } from '../store/reviewed.ts'
import { asks, graded } from '../store/signals.ts'
import { targetRef } from '../store/targets.ts'
import { verdictMessage } from '../store/trail.ts'
import type { Board } from '../rails/ci-green/index.ts'
import { carried as rows } from '../rails/completion-audit/index.ts'
import { handled } from './handled.ts'
import { prTitle, tested, testedFacts } from './pr.ts'
import { BOARD, headOf, opened, outgoing, rehearsalBranch, reviewedWith, rulesOn, title } from './push.ts'
import { ASKED, GRADING, LIVE, SKIPPED, type Live } from './ready.ts'
import { checked } from './seat.ts'
import { work, type Hit } from './theirs.ts'
import { UNRUN } from './triggers.ts'
import { tried } from './unread.ts'
import { outstanding } from './outstanding.ts'
import { listed, settled } from './unruled.ts'
import { railWaivers, waived } from './waived.ts'
import { diffOf, drop, FORK, get, maybe, put, repoName, srcDir } from './workspace.ts'

/**
 * An outside job is signed off without a terminal. A plan waiting at step 7 gets one
 * card, an issue on our own repo, and a label answers it: `go` signs the head the card shows, `no`
 * refuses it -- with a comment from the person signing off it goes back to the builder, without one it
 * waits for a person -- and `talk` hands it to a person and leaves the card open. The card is for one head: a new
 * round closes it and opens the next, so a label only ever signs the bytes its card showed.
 */
export interface Signed { plan: number; card: number; did: 'opened' | 'adopted' | Answer | 'superseded' | 'withdrawn' | 'shut' }

const FILE = 'signoff'

/** `<digest> <ISO time>`, written before `desk.open` and dropped after `save`: a card listed at that digest is the one our failed create made. */
const FILING = 'signoff.filing'

/** How long a card our create may have made can stay missing from `desk.listed()` before the tick files again. */
const PENDING = 10 * 60_000

/**
 * Step 2 is the build in templates/pr-path.ts: the words of a `no` go to whoever can change the code. The
 * approval row's reason is a slug (`approvals.reason` is checked); the words themselves go in `refusal.md`.
 */
const BUILD = 2

interface Kept { no: number; digest: string; url: string; shut: boolean }

export function signoffs(db: Db, root: string, desk: Desk, read: Read, now: Date = new Date()): Signed[] {
  const cards = batch(db, root).filter((c) => c.kind === 'plan' && waiting(db, c))
  const live = new Set(cards.map((c) => c.id))
  const gone = carded(db, root).filter((id) => !live.has(id)).map((id) => withdraw(db, root, id, desk))
  return [...gone.filter((s) => s !== null), ...cards.flatMap((c) => tried(db, root, c.id, () => keptOf(root, c.id)?.no ?? null, () => one(db, root, c, desk, read, now)))]
}

/** An outside plan whose checkout still holds the head the ready gate proved: the only head a label can sign. */
function waiting(db: Db, card: Card): boolean {
  const plan = planById(db, card.id)
  return plan.origin === null && plan.target_id !== null && plan.head_digest === card.digest
}

function one(db: Db, root: string, card: Card, desk: Desk, read: Read, now: Date): Signed[] {
  const kept = keptOf(root, card.id)
  if (kept !== null && kept.digest !== card.digest) {
    if (!kept.shut) desk.close(kept.no, 'Superseded: a new round changed the head. The next card replaces this one.')
    return [{ plan: card.id, card: kept.no, did: 'superseded' }, ...opening(db, root, card, desk, read, now)]
  }
  if (kept === null) return opening(db, root, card, desk, read, now)
  if (kept.shut) {
    const other = unkept(db, root, card.id, desk)
    if (other === null) return []
    save(root, card.id, other.kept)
    return [answered(db, root, card, other.kept, other.seen, desk, now)]
  }
  const seen = desk.seen(kept.no)
  if (seen.answer !== null) return [answered(db, root, card, kept, { ...seen, answer: seen.answer }, desk, now)]
  if (seen.open) return []
  save(root, card.id, { ...kept, shut: true })
  tell(root, card, 'asked', `the card was closed without an answer: ${kept.url}`, now)
  return [{ plan: card.id, card: kept.no, did: 'shut' }]
}

function answered(db: Db, root: string, card: Card, kept: Kept, seen: Seen & { answer: Answer }, desk: Desk, now: Date): Signed {
  const close = (comment: string): void => { if (seen.open) desk.close(kept.no, comment) }
  if (seen.answer === 'go') {
    approve(db, root, 'plan', card.id, 'ceo')
    resume(db, card.id)
    close(`Signed at ${card.digest.slice(0, 12)}. It goes out on the next tick.`)
    drop(root, card.id, FILE)
  } else if (seen.answer === 'talk') {
    desk.unlabel(kept.no, 'talk')
    tell(root, card, 'asked', `wants to talk about it: ${kept.url}${seen.words === null ? '' : ` (${flat(seen.words)})`}`, now)
  } else {
    const words = wordsOf(db, root, card.id, seen.words, desk)
    refuse(db, root, 'plan', card.id, words === null ? 'signoff.no_words' : 'signoff.no', 'ceo')
    if (words === null) {
      needsCeo(db, planById(db, card.id))
      save(root, card.id, { ...kept, shut: true })
      close('Refused with no words, so it waits for the COO.')
      tell(root, card, 'asked', `refused at sign-off with no words: ${kept.url}`, now)
    } else {
      db.transaction(() => { clear(db, card.id); rewind(db, card.id, BUILD) })()
      put(root, card.id, 'refusal.md', said(kept.url, words))
      put(root, card.id, 'issue.md', ruled(get(root, card.id, 'issue.md'), words, now.toISOString().slice(0, 10)))
      close('Refused. It goes back to the builder with your words, and they are now part of its brief; a new card comes with the next round.')
      drop(root, card.id, FILE)
      tell(root, card, 'refused', `back to the builder: ${flat(words)}`, now)
    }
  }
  return { plan: card.id, card: kept.no, did: seen.answer }
}

function wordsOf(db: Db, root: string, plan: number, card: string | null, desk: Desk): string | null {
  const { fork, no } = rehearsalOf(db, root, plan, desk)
  const all = [...(card === null ? [] : [card]), ...(no === null ? [] : desk.lines(fork, no))]
  return all.length === 0 ? null : all.join('\n\n')
}

function rehearsalOf(db: Db, root: string, plan: number, desk: Desk): { fork: string; no: number | null } {
  const fork = `${FORK}/${repoName(subjectOf(db, plan).repo)}`
  return { fork, no: desk.rehearsal(fork, rehearsalBranch(root, plan)) }
}

function opening(db: Db, root: string, card: Card, desk: Desk, read: Read, now: Date): Signed[] {
  const [digest, at] = (maybe(root, card.id, FILING) ?? '').trim().split(' ')
  const filing = digest === card.digest ? Date.parse(at ?? '') : null
  const found = same(db, root, card.id, card.digest, desk)
  if (found !== undefined && filing === null) {
    save(root, card.id, { no: found.no, digest: card.digest, url: found.url, shut: false })
    logged(db, { plan: card.id, kind: 'card_adopted', actor: 'signoff', outcome: 'refuse',
      message: `#${String(found.no)} already open at ${card.digest.slice(0, 12)}`, pointer: found.url, run: null })
    return [{ plan: card.id, card: found.no, did: 'adopted' }]
  }
  if (found === undefined && filing !== null && now.getTime() - filing < PENDING) return []
  const body = found?.body ?? bodyFor(db, root, card, desk, read)
  if (found === undefined) put(root, card.id, FILING, `${card.digest} ${now.toISOString()}\n`)
  const made = found ?? desk.open(titleFor(db, root, card.id), body)
  const sheeted = body.startsWith('**Fact sheet**')
  logged(db, { plan: card.id, kind: 'card_facts', actor: 'signoff', outcome: sheeted ? 'pass' : 'refuse',
    message: sheeted ? 'with fact sheet' : 'without fact sheet', pointer: made.url, run: null })
  const flagged = [['open_findings', outstanding(db, root, card.id, headOf(root, card.id).sha).open], ['skipped_tests', tested(diffOf(root, card.id)).skipped]] as const
  for (const [kind, all] of flagged) if (all.length > 0) logged(db, { plan: card.id, kind, actor: 'signoff', outcome: 'refuse', message: all.join(' '), pointer: made.url, run: null })
  save(root, card.id, { no: made.no, digest: card.digest, url: made.url, shut: false })
  drop(root, card.id, FILING)
  tell(root, card, 'signoff', `sign it off: ${made.url}`, now)
  return [{ plan: card.id, card: made.no, did: 'opened' }]
}

/** A card whose plan left step 7 some other way -- signed at the terminal, or sent back for a round -- is closed, not left to be answered. */
function withdraw(db: Db, root: string, id: number, desk: Desk): Signed | null {
  const kept = keptOf(root, id)
  if (kept === null) return null
  const signed = planSigned(db, id, kept.digest)
  if (!kept.shut) {
    desk.close(kept.no, signed ? 'Signed at the terminal; this card is done.'
      : 'Withdrawn: the job went back for another round before an answer. A new card comes with it.')
  }
  drop(root, id, FILE)
  return { plan: id, card: kept.no, did: 'withdrawn' }
}

interface Subject { repo: string; issue_no: number; part: string }

function subjectOf(db: Db, plan: number): Subject {
  const row = targetRef(db, planById(db, plan).target_id)
  if (row === null) throw new Error(`plan ${String(plan)} has no target row`)
  return row
}

/** No `owner/repo#n` and no upstream url anywhere a reference is read: our repo is public, and either would put a line on their thread. */
function titleFor(db: Db, root: string, plan: number): string {
  const s = subjectOf(db, plan)
  return `Sign-off: ${repoName(s.repo)} ${String(s.issue_no)}${s.part === '' ? '' : ` ${s.part}`}, ${title(root, plan)}`
}

/**
 * Everything the person signing off judges on, readable on a phone: what it is, what it changes, what passed, the
 * commit on our fork, and the words the maintainer will read, fenced so no mention or reference in
 * them pings anyone or links anything before that person says go.
 */
function bodyFor(db: Db, root: string, card: Card, desk: Desk, read: Read): string {
  const s = subjectOf(db, card.id)
  const head = headOf(root, card.id)
  const open = opened(db, card.id)
  const { fork, no } = rehearsalOf(db, root, card.id, desk)
  const files = no === null ? '' : `[the diff on our fork](https://github.com/${fork}/pull/${String(no)}/files); `
  const ci = boardOf(root, card.id)
  const text = open === null ? card.text : lastMessage(head.dir)
  const fence = '`'.repeat(Math.max(3, longest(text) + 1))
  return [
    ...sheet(db, root, card, desk, head.sha, ci, hitsOf(db, root, card.id, read)),
    `**${repoName(s.repo)} ${String(s.issue_no)}**: ${title(root, card.id)}`,
    '',
    headline(card.marks.every((m) => m.ok), ci),
    '',
    `- Upstream: ${code(s.repo)} issue ${code(String(s.issue_no))}, written as code so this card leaves no mark on their thread`,
    `- Change: ${card.change.trim().split('\t').join(', ')}; ${files}[the commit on our fork](https://github.com/${fork}/commit/${head.sha})`,
    `- Gates: ${card.marks.map((m) => `${m.name} ${m.ok ? 'pass' : 'NOT PASSED'}`).join(', ')}`,
    ...railWaivers(root, card.id), ...modes(root, card.id), ...precedents(db, card.id), ...lived(root, card.id, head.sha),
    ci === null ? `- ${maybe(root, card.id, 'ci.unrun') === head.sha ? UNRUN : 'this repo has no CI'}; checked with: ${ranAt(db, root, card.id)}` : `- Their CI on our fork: ${ciLine(ci)}`,
    ...forkPass(db, root, card.id, head.sha),
    open === null
      ? `- Goes out as: a new pull request titled ${code(prTitle(root, card.id))}`
      : `- Goes out as: a follow-up commit on our open pull request ${code(open)}`,
    '',
    open === null ? '**What the maintainer reads**' : '**The commit message the maintainer reads**',
    '',
    `${fence}markdown`,
    text,
    fence,
    '',
    ...fenced('**The commit it goes out as**', open === null ? outgoing(root, card.id, s.repo, card.text) : null), ...unsaid(root, card.id, open === null ? text : null),
    ...described(root, card.id, s.repo, open, read), ...answers(db, root, card.id), ...found(handled(root, card.id, head.sha)), ...ruledFindings(outstanding(db, root, card.id, head.sha).ruled),
    ...fenced('**The decision asked of you**', asked(db, card.id)),
    '**Answer with one label.** `go` sends it. `no` refuses it: comment on the card or on a line of the diff first and the builder reworks against your words. `talk` hands it to the COO.',
    '',
    `<sub>plan ${String(card.id)}, head ${head.sha.slice(0, 12)}, digest ${card.digest.slice(0, 12)}</sub>`,
    '',
  ].join('\n')
}

function sheet(db: Db, root: string, card: Card, desk: Desk, sha: string, ci: Board[] | null, hits: Hit[]): string[] {
  const s = subjectOf(db, card.id)
  const diff = diffOf(root, card.id)
  const rules = ruleFacts(root, card.id, s.repo, desk.issue(s.repo, s.issue_no), card.text)
  const groups: [string, Fact[]][] = [
    ['Diff', diffFacts(diff)],
    ['Their work', theirFacts(hits)],
    ['Tests', [...testFacts(db, card.id, diff, ci), ...testedFacts(diff)]],
    ...(ci === null ? [] : [['Their CI', ciFacts(ci)] satisfies [string, Fact[]]]),
    ['Greptile', greptileFacts(db, root, card.id, sha)],
    ['Our gates', facts(db, card.id)],
    ['Their contributing rules', rules.filter((f) => f.name !== 'pace')],
    ['Pace', rules.filter((f) => f.name === 'pace')],
  ]
  const lines = groups.map(([name, all]) => `- ${name}: ${all.map((f) => `${f.name}: ${code(f.says)}${f.ok ? '' : ' (open)'}`).join('; ')}`)
  const coding = hits.filter((h) => h.code).map((h) => `${code(h.url)} (${h.files.map((f) => code(f)).join(', ')})`)
  const first = coding.length === 0 ? '**Fact sheet**' : `**Fact sheet**: a maintainer branch works on this code: ${coding.join('; ')}`
  return [first, '', ...lines, `- Verdict: ${verdict(groups.flatMap(([, all]) => all))}`, '']
}

function hitsOf(db: Db, root: string, plan: number, read: Read): Hit[] {
  const target = pushTarget(db, planById(db, plan))
  if (target === null) throw new Error(`plan ${String(plan)} has no target row`)
  return work(read, root, plan, target)
}

function theirFacts(hits: Hit[]): Fact[] {
  if (hits.length === 0) return [{ name: 'none', ok: true, says: 'no open upstream pull request or recent branch touches our files' }]
  return hits.map((h) => ({ name: h.files.length === 0 ? 'named' : h.same ? 'same functions' : 'other functions', ok: false, says: h.says }))
}

export function verdict(all: Fact[]): string {
  const open = all.find((f) => !f.ok)
  return open === undefined ? 'All checks clean; your call is taste only' : `Open: ${open.name}: ${code(open.says)}`
}

/**
 * PR text written in advance (`cf queue add --pr`) can leave out a file the build changed. The card names
 * each one the text never mentions, by path or by name, so the gap is seen before `go`.
 */
function unsaid(root: string, plan: number, text: string | null): string[] {
  if (text === null || maybe(root, plan, 'pr.md') === null) return []
  const left = parse(diffOf(root, plan)).map((f) => f.path).filter((p) => !text.includes(p) && !text.includes(basename(p)))
  return left.length === 0 ? [] : [`**Not in the PR text:** ${left.map((p) => code(p)).join(', ')}`, '']
}

function described(root: string, plan: number, repo: string, open: string | null, read: Read): string[] {
  const md = maybe(root, plan, 'pr.md')
  if (open === null || md === null || bodyOf(repo, prNumber(open), read).trim() === md.trim()) return []
  return ['**The pull request description is not pr.md:** sending this replaces it with pr.md.', '']
}

/** Each reviewer ask with the hand-back's `R` row that answers it; with no row, no pointer or no readable fence, the ask is open. */
function answers(db: Db, root: string, plan: number): string[] {
  const all = asks(db, plan)
  if (all.length === 0) return []
  const done = rows(maybe(root, plan, 'step-2.handback.md') ?? '')
  return ['**Reviewer asks since the last push**', '', ...all.map((s) => {
    const row = typeof done === 'string' ? undefined : done.get(`R${String(s.id)}`)
    const pointer = row?.pointer?.trim() ?? ''
    return `- \`R${String(s.id)}\` ${s.author}: ${code(flat(s.body ?? ''))} — ${row === undefined || pointer === '' ? 'open' : `${row.status} at ${code(pointer)}`}`
  }), '']
}

function found(all: { id: string; text: string; how: string | null }[]): string[] {
  return all.length === 0 ? [] : ['**Bot findings on the pull request**', '', ...all.map((f) => `- \`${f.id}\` ${code(flat(f.text.replace(`- ${f.id} `, '').trim()))} — ${f.how === null ? 'open' : code(f.how)}`), '']
}

function ruledFindings(all: { id: string; reason: string }[]): string[] {
  return all.length === 0 ? [] : ['**Ruled findings**', '', ...all.map((f) => `- \`${f.id}\` ${code(f.reason)}`), '']
}

/** The valid decision block on the plan's newest `director` event; null when that event is anything but `needs_coo` or `needs_ceo`. */
function asked(db: Db, plan: number): string | null {
  const last = ofKind(db, 'director', 'coo_lite').filter((e) => e.plan === plan).at(-1)
  if (last?.outcome !== 'needs_coo' && last?.outcome !== 'needs_ceo') return null
  const read = decision(last.message)
  return 'block' in read ? read.block : null
}

function fenced(heading: string, block: string | null): string[] {
  if (block === null) return []
  const fence = '`'.repeat(Math.max(3, longest(block) + 1))
  return [heading, '', fence, block, fence, '']
}

function modes(root: string, plan: number): string[] {
  const named = ([[4, 'review'], [5, 'senior_review']] as const).flatMap(([step, gate]) => {
    const mode = maybe(root, plan, `step-${String(step)}.mode`)
    return mode === null ? [] : [`${gate} ${mode.trim()}`]
  })
  return named.length === 0 ? [] : [`- Review mode: ${named.join('; ')}`]
}

function precedents(db: Db, plan: number): string[] {
  const id = reviewSince(db, plan, 5, 0)
  const answered = id === null ? [] : [...(verdictMessage(db, id) ?? '').matchAll(/^- (\S+) \| (kept|changed: .+)$/gm)]
  if (answered.length === 0) return []
  const changed = answered.filter((m) => m[2] !== 'kept').map((m) => code(m[1] ?? ''))
  return [`- precedents: ${String(answered.length)} checked, ${String(changed.length)} changed${changed.length === 0 ? '' : `: ${changed.join(', ')}`}`]
}

function lived(root: string, plan: number, sha: string): string[] {
  const saved = JSON.parse(maybe(root, plan, LIVE) ?? 'null') as Live | null
  return saved?.sha !== sha ? [] : saved.runs.map((r) => `- Live test: ${r.ok ? 'pass' : 'FAILED'} ${code(r.command)}, log ${code(r.log)}`)
}

/** Green is said only of what finished green: a workflow the gate did not judge is still on the card, and still counts here. */
function headline(passed: boolean, ci: Board[] | null): string {
  if (!passed) return 'Waiting on you, but not every gate passed: read the marks first.'
  if (ci === null) return 'Waiting on you. The four gates passed.'
  const off = ci.filter((r) => state(r) !== 'green').length
  if (off === 0) return 'Waiting on you. The four gates passed and every one of their workflows is green on our fork.'
  return `Waiting on you. The four gates passed, but ${String(off)} of their workflows ${off === 1 ? 'is' : 'are'} not green: read the CI line first.`
}

function greptileLine(db: Db, root: string, plan: number, sha: string): string {
  const score = graded(db, plan, sha)?.score ?? null
  const [at, ...why] = (maybe(root, plan, SKIPPED) ?? '').trim().split(' ')
  if (score === null && at === sha) return `skipped: ${why.join(' ')}`
  if (score === null) return waived(root, plan, sha) ?? `no score at this head; ready went on after ${String(GRADING)} ticks without one`
  return `${String(score)}/5 at this head`
}

function forkPass(db: Db, root: string, plan: number, sha: string): string[] {
  const line = `- Greptile on our fork: ${greptileLine(db, root, plan, sha)}`
  const first = (maybe(root, plan, ASKED) ?? '').split(' ')[0] ?? ''
  if (first === '') return [line, `- Greptile config: ${maybe(root, plan, SKIPPED) === null ? 'not asked' : 'skipped: quota'}`]
  const ruled = settled(root, plan, first)
  const kept = listed(root, plan, first).filter((f) => f.text.includes('alt="P2"') && (ruled.get(f.id)?.startsWith('accepted:') ?? true))
    .map((f) => `${f.id} ${code(f.text.split(' ')[2] ?? '')}: ${code(ruled.get(f.id) ?? 'open')}`)
  const counts = rulesOn(root, plan, first)
  return [line, `- Greptile config: ${reviewedWith(root, plan, first)}`, ...(counts === null ? [] : [`- Greptile rules: ${counts}`]),
    ...(kept.length === 0 ? [] : [`- P2s carried to the maintainer: ${kept.join('; ')}`])]
}

function ciLine(ci: Board[]): string {
  const judged = ci.filter((r) => r.gates)
    .map((r) => r.base === undefined ? `${r.workflow} ${state(r)}` : `${r.workflow} red on the base too (${r.base.join(', ')})`)
  const rest = ci.filter((r) => !r.gates).map((r) => `${r.workflow} ${state(r)}`)
  return rest.length === 0 ? judged.join(', ') : `${judged.join(', ')}; also ran, not judged on: ${rest.join(', ')}`
}

function state(r: Board): string {
  if (r.status !== 'completed') return 'still running'
  return r.conclusion === 'success' ? 'green' : r.conclusion === 'failure' ? 'red' : r.conclusion
}

function ranAt(db: Db, root: string, plan: number): string {
  const ran = checked(db, root, planById(db, plan), srcDir(root, plan), diffOf(root, plan)).checks?.split('\n\n')[0] ?? '- none'
  return ran === '- none' ? 'none' : ran.split('\n').map((l) => l.replace(/^- /, '')).join('; ')
}

function boardOf(root: string, plan: number): Board[] | null {
  const saved = maybe(root, plan, BOARD)
  const board = saved === null ? [] : JSON.parse(saved) as Board[]
  return board.length === 0 ? null : board
}

function lastMessage(dir: string): string {
  return execFileSync('git', ['log', '-1', '--format=%B'], { cwd: dir, encoding: 'utf8' }).trimEnd()
}

function longest(text: string): number {
  return Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
}

function code(text: string): string {
  const tick = '`'.repeat(longest(text) + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${tick}${pad}${text}${pad}${tick}`
}

/**
 * A `no` with words joins the brief: a D row the builder must answer and a Must not break line the
 * reviewers hold. `refusal.md` carries them for one round; the brief carries them for every round after it.
 */
export function ruled(brief: string, words: string, day: string): string {
  const said = `The CEO's ruling at sign-off (${day}): ${words.replace(/\s+/g, ' ').trim()}`
  const next = Math.max(0, ...[...brief.matchAll(/^\s*[-*]\s*\**D(\d+)/gm)].map((m) => Number(m[1]))) + 1
  const lines = brief.trimEnd().split('\n')
  const cased = under(lines, '## Cases', `- D${String(next)} ${said}`)
  const held = under(lines, '## Must not break', `- ${said}`)
  if (!cased && !held) lines.push('', "## The CEO's rulings", '', `- D${String(next)} ${said}`)
  return `${lines.join('\n')}\n`
}

/** Adds `line` as the last bullet of the section under `heading`; false where the brief has no such section. */
function under(lines: string[], heading: string, line: string): boolean {
  const from = lines.findIndex((l) => l.trimEnd() === heading)
  if (from === -1) return false
  const next = lines.findIndex((l, i) => i > from && l.startsWith('## '))
  let at = next === -1 ? lines.length : next
  while (at > from + 1 && (lines[at - 1] ?? '').trim() === '') at -= 1
  lines.splice(at, 0, line)
  return true
}

function said(url: string, words: string): string {
  return `the CEO on the sign-off card ${url}:\n\n${words}\n\nspans:\n  - signoff\n`
}

function flat(words: string): string {
  return words.replace(/\s+/g, ' ').slice(0, 140)
}

function tell(root: string, card: Card, kind: Kind, note: string, now: Date): void {
  const event: Event = { at: now.toISOString(), plan: card.id, ticket: card.title.split(' ')[0] ?? `plan ${String(card.id)}`,
    kind, step: 7, name: 'sign-off', note }
  record(root, [event])
  notify([event])
}

function carded(db: Db, root: string): number[] {
  return allPlans(db).filter((p) => p.origin === null && p.target_id !== null && maybe(root, p.id, FILE) !== null).map((p) => p.id)
}

/** The open card filed for `plan` at `digest`, read off its title and the footer `bodyFor` writes. */
function same(db: Db, root: string, plan: number, digest: string, desk: Desk): ReturnType<Desk['listed']>[number] | undefined {
  const title = titleFor(db, root, plan)
  return desk.listed().find((c) => c.title === title && c.body.includes(`digest ${digest.slice(0, 12)}</sub>`))
}

/** With the kept card shut, the answered open card at its digest: a label on a card the kept file lost. */
export function unkept(db: Db, root: string, plan: number, desk: Desk): { kept: Kept; seen: Seen & { answer: Answer }; shut: number } | null {
  const kept = keptOf(root, plan)
  if (kept?.shut !== true) return null
  const other = same(db, root, plan, kept.digest, desk)
  if (other === undefined) return null
  const seen = desk.seen(other.no)
  return seen.answer === null ? null : { kept: { no: other.no, digest: kept.digest, url: other.url, shut: false }, seen: { ...seen, answer: seen.answer }, shut: kept.no }
}

function keptOf(root: string, plan: number): Kept | null {
  const line = maybe(root, plan, FILE)?.trim()
  if (line === undefined || line === '') return null
  const [no, digest, url, shut] = line.split(' ')
  return { no: Number(no), digest: digest ?? '', url: url ?? '', shut: shut === 'shut' }
}

function save(root: string, plan: number, kept: Kept): void {
  put(root, plan, FILE, `${String(kept.no)} ${kept.digest} ${kept.url}${kept.shut ? ' shut' : ''}\n`)
}
