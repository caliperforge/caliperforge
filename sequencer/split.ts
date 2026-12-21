import { rmSync } from 'node:fs'
import type { IssueComment } from '../cli/gh.ts'
import { LANE } from '../cli/plan.ts'
import { logged } from '../store/events.ts'
import { filesOf, record } from '../store/files.ts'
import type { Db } from '../store/index.ts'
import { planOfOrigin } from '../store/origins.ts'
import { addPart, claimedPart, linkPart, partAt, partOf, partsOf, queuePart, releasable, waitingOn } from '../store/parts.ts'
import { internal, originIssue, planById, type PlanRow, rewind } from '../store/plans.ts'
import type { SignalRow } from '../store/signals.ts'
import { human, type Part, writable } from './brief.ts'
import type { Outcome } from './kind.ts'
import { languageOfPath, TEST } from './route.ts'
import { said as stated, WIRE, type Wire } from './push.ts'
import { doneIds, drop, FORK, get, maybe, put, srcDir } from './workspace.ts'
import { bequeathed, inheritedBy } from './bequeathed.ts'
import { laid } from './founded.ts'
import { homeOf } from './home.ts'
import { approved } from './approve.ts'
import { words } from './signals.ts'
import { landed } from './landed.ts'
import { firstLine } from './unpolled.ts'
import { preread, relayed } from './relayed.ts'
import { MEASURE } from './reroute.ts'

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const CUT = 6000
const OURS = /^([\w-]+)\/([\w-]+): /

/**
 * Every part becomes an issue of ours, titled `<parent><letter>: …` in the order the parts
 * land, carrying the parent's lane; every part with no `after` is queued at the parent's priority and the parent's
 * issue says where its work went. The parent plan ends here with no build. A split of somebody else's
 * approved ticket is filed on our repo as internal-only parts titled `p<plan><letter>: …` that build against
 * `asm/<plan>`, pushed to our fork at the parent's `base.sha` before any part is filed; an unapproved one is not the machine's to file: the parts wait for a person instead.
 * On any repo a measure part is a gate line on the parent's ask, not a plan, and a split whose every part is one waits for a person.
 * Filing is resumable -- a part already on file is not filed twice -- so a `gh` that fails half way is
 * a blip the next tick finishes.
 */
export function parted(db: Db, root: string, plan: PlanRow, parts: Part[], wire: Wire = WIRE): Outcome {
  const why = unfileable(db, plan, parts)
  if (why !== null) {
    put(root, plan.id, 'question.md', `${why}. The brief writer's parts, in landing order, for the COO to file or refuse:\n\n${parts.map(render).join('\n\n')}\n`)
    drop(root, plan.id, 'split.md')
    return { outcome: 'needs_ceo', spans: ['split'], note: `${why}: ${String(parts.length)} parts wait for the COO` }
  }
  const parent = originIssue(plan)
  const ask = maybe(root, plan.id, 'ask.md')
  const source = parent === null ? `plan ${String(plan.id)}` : `#${String(parent)}`
  const section = ask === null ? '' : carried(ask, '## Parent ticket', source)
  try {
    if (!internal(plan)) laid(db, root, plan, wire)
    const said = comments(parent === null ? [] : wire.thread?.(homeOf(plan), parent) ?? [], source)
    const carry = [section, said].filter((s) => s !== '').join('\n\n').replace(/^(?:Base:|\*\*Base:\*\*) .*$\n?/gm, (line) => internal(plan) ? line : '')
    const gated = parts.filter((p): p is Part & { measure: string } => p.measure !== undefined)
    const kept = [...parts.keys()].filter((n) => parts[n]?.measure === undefined)
    const urls = new Map(kept.map((n) => [n, filed(db, plan, parent === null ? `p${String(plan.id)}` : String(parent), parts, n, carry, wire)]))
    const on = (n: number): string => ref(urls.get(n) ?? '', homeOf(plan))
    const started = kept.filter((n) => waited(parts, n) === null)
    bequeathed(db, root, plan.id)
    for (const n of started) queue(db, root, plan, n)
    const waits = kept.flatMap((n) => { const at = waited(parts, n); return at === null ? [] : [`${on(n)} waits on ${on(at)}`] })
    const gates = gated.map((p) => `COO gate: ${p.title}: ${p.measure}; ends: ${p.ends}`)
    const fresh = gates.filter((g) => !(ask ?? '').split('\n').includes(g))
    if (fresh.length > 0) put(root, plan.id, 'ask.md', `${(ask ?? '').trimEnd()}\n\n${fresh.join('\n')}\n`)
    if (parent !== null) {
      wire.comment(homeOf(plan), parent, `The brief writer found this is ${String(parts.length)} jobs, not one: ${[...kept.map(on), ...gated.map((p) => `the COO gate "${p.title}"`)].join(', ')}. ${[`${started.map(on).join(', ')} started`, ...waits].join('; ')}. This issue closes when every ${gated.length === 0 ? 'one' : 'filed part'} lands.`)
    }
    return { outcome: 'pass', spans: [], split: true, note: [`split into ${kept.map(on).join(', ')}; ${started.map(on).join(', ')} queued`, ...gates].join('; ') }
  } catch (error) {
    logged(db, { plan: plan.id, kind: 'swallowed', actor: 'split', outcome: 'pass', message: firstLine(error), pointer: null, run: null })
    const note = error instanceof Error ? error.message : String(error)
    return { outcome: 'refuse', spans: ['gh'], blip: true, note: `split: ${note}` }
  }
}

export function comments(thread: IssueComment[], source: string): string {
  return thread.length === 0 ? '' : carried(thread.map((c) => `### ${c.author.login}\n\n${c.body.trim()}`).join('\n\n'), '## Parent comments', source)
}

/**
 * An outside brief whose files span languages, as the split fence of one part per language, each After the one before:
 * sources by language first, then tests, and files in no language with the first part. Null when it spans one.
 */
export function languages(plan: PlanRow, brief: string): string | null {
  if (internal(plan)) return null
  const paths = writable(brief).map((f) => f.path)
  const groups = new Map<string | null, string[]>()
  for (const path of [...paths.filter((p) => !TEST.test(p)), ...paths.filter((p) => TEST.test(p))]) {
    const language = languageOfPath(path) ?? (/\.[cm]?tsx?$/.test(path) ? 'typescript' : null)
    groups.set(language, [...groups.get(language) ?? [], path])
  }
  const parts = [...groups].filter((g): g is [string, string[]] => g[0] !== null)
  if (parts.length < 2) return null
  parts[0]?.[1].push(...groups.get(null) ?? [])
  const id = String(plan.id)
  const spans = parts.map(([language]) => language).join(' and ')
  return ['---', 'outcome: split', 'parts:', ...parts.flatMap(([language, files]) => [
    `  - title: ${language} part of ${human(brief).title ?? ''}`, `    what: plan ${id}'s ${language} files: ${files.join(', ')}`,
    `    why: plan ${id}'s brief spans ${spans}; each language has its own builder`,
    `    ends: every case of the brief those files answer holds on asm/${id}`]), '---', ''].join('\n')
}

/**
 * After a part lands on main: the parts that wait on it are queued, or, every other part landed, the parent's issue is
 * closed with the sha that finished it. Only the close and the waiters' artifact downloads touch the network, and one that fails is
 * said in the note rather than undoing a landing.
 */
export function following(db: Db, root: string, plan: PlanRow, sha: string, wire: Wire = WIRE): string | null {
  const row = partOf(db, plan.id)
  if (row === undefined) return null
  const parent = planById(db, row.parent)
  const queued = waitingOn(db, parent.id, row.n).map((n) => [n, queue(db, root, parent, n)] as const)
  const failed = relayed(db, root, plan.id, letter(row.n), queued.flatMap(([, id]) => id === null ? [] : [id]), wire.runs)
  if (queued.length > 0) return [...queued.map(([n, id]) => `part ${letter(n)} queued as plan ${String(id)}`), ...failed].join('; ')
  const rest = partsOf(db, parent.id).filter((p) => p.n !== row.n)
  if (!rest.every((p) => landed(db, p.plan))) return null
  const issue = originIssue(parent)
  if (issue === null) return assemble(db, root, parent)
  const closed = close(db, parent, issue, sha, wire)
  const up = following(db, root, parent, sha, wire)
  return up === null ? closed : `${closed}; ${up}`
}

/** An outside parent goes back to senior on its checkout of `asm/<id>`, to be sent upstream as one change. */
function assemble(db: Db, root: string, parent: PlanRow): string {
  const branch = `asm/${String(parent.id)}`
  const parts = partsOf(db, parent.id)
  const files = parts.flatMap((p) => p.plan === null ? [] : filesOf(db, p.plan)).filter((f, at, all) => all.findIndex((g) => g.path === f.path) === at)
  const lines = ['**What:**', '**Why:**'].map((key) => [key, [...new Set(parts.flatMap((p) => p.plan === null ? [] : stated(maybe(root, p.plan, 'issue.md') ?? '', [key])))].join(' ')] as const)
    .flatMap(([key, line]) => line === '' ? [] : [`${key} ${line}`])
  const issue = [get(root, parent.id, 'ask.md').trimEnd(), '', ...(lines.length === 0 ? [] : [...lines, '']), `## Parts, joined on ${branch}`, '',
    ...parts.map((p) => `- ${p.title}`), '', '## Cases', '', `- D1 every part's cases hold together on ${branch}`,
    '- D2 a gap between parts is refused: a case no part answers, a name one part adds and no part uses, a change two parts make twice', '',
    '## Files', '', ...files.map((f) => `- ${f.path}`), ''].join('\n')
  put(root, parent.id, 'issue.md', issue)
  record(db, parent.id, files)
  put(root, parent.id, 'step-2.handback.md', ['---', 'done:',
    ...doneIds(issue).flatMap((id) => [`  - id: ${id}`, '    status: done', `    pointer: ${branch}`]), '---', ''].join('\n'))
  rmSync(srcDir(root, parent.id), { recursive: true, force: true })
  rewind(db, parent.id, 5)
  return `the last part landed; plan ${String(parent.id)} assembles ${branch} at senior`
}

function close(db: Db, plan: PlanRow, issue: number, sha: string, wire: Wire): string {
  try {
    wire.close(homeOf(plan), issue, sha)
    return `the last part landed; #${String(issue)} closed`
  } catch (error) {
    logged(db, { plan: plan.id, kind: 'swallowed', actor: 'split', outcome: 'pass', message: firstLine(error), pointer: null, run: null })
    return `the last part landed; closing #${String(issue)} failed: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** A part's own split filed by a person as `<part issue><letter>: …` joins the part's plan as the machine's would. */
export function claimed(db: Db, root: string, issue: { url: string; title: string; body: string }): boolean {
  const [, no, at] = /^(\d+)([a-z])\b/.exec(issue.title) ?? []
  if (no === undefined || at === undefined) return false
  const plan = claimedPart(db, issue.url.replace(/\d+$/, no))
  if (plan === null) return false
  const n = LETTERS.indexOf(at)
  addPart(db, { parent: plan, n, url: issue.url, title: issue.title, body: issue.body, after: n === 0 ? null : n - 1 })
  queue(db, root, planById(db, plan), 0)
  return true
}

/** Why a split cannot be filed by the machine, or null when it can. */
function unfileable(db: Db, plan: PlanRow, parts: Part[]): string | null {
  if (internal(plan) && originIssue(plan) === null) return 'the plan names no issue of ours to split'
  if (!internal(plan) && !approved(db, plan)) return 'an unapproved ticket on somebody else\'s repository is split by the COO, not the machine'
  const foreign = parts.find((p) => (OURS.exec(p.title)?.[1] ?? FORK) !== FORK)
  if (foreign !== undefined) return `part "${foreign.title}" names ${repoOf(plan, foreign)}, which is not a repo of ours`
  return parts.some((p) => p.measure === undefined) ? null : `every part is a COO gate: ${parts.map((p) => `${p.title}: ${p.measure ?? ''}`).join('; ')}`
}

/** The parent's ask or comments without an `After:` gate and with each `## ` heading made `### `, which `afterOf` and `said` would read as the part's. */
function carried(ask: string, heading: string, source: string): string {
  const text = ask.replace(/^After: #\d+(?:, #\d+)*\b.*\n?/gm, '').replace(/^## /gm, '### ')
  return `${heading}\n\n${text.length > CUT ? `${text.slice(0, CUT)}\ncut, see ${source}` : text.trimEnd()}`
}

function filed(db: Db, plan: PlanRow, prefix: string, parts: Part[], n: number, section: string, wire: Wire): string {
  const held = partAt(db, plan.id, n)
  if (held !== undefined) return held.url
  const part = parts[n]
  if (part === undefined) throw new Error(`no part ${String(n)}`)
  const after = waited(parts, n)
  const prior = after === null ? undefined : partAt(db, plan.id, after)?.url
  const home = homeOf(plan), repo = repoOf(plan, part)
  if (repo !== home) wire.create?.(repo)
  const title = `${prefix}${letter(n)}: ${part.title.replace(OURS, '')}`
  const of = `${letter(n)} of ${String(parts.length)}`
  const id = String(plan.id)
  const body = [`**What:** ${part.what}`, `**Why:** ${part.why}`, `**When it ends:** ${part.ends}`, '',
    internal(plan) ? `Part ${of} of ${repo === home ? '' : home}#${prefix}, split by the brief writer.`
      : `Internal only: part ${of} of plan ${id}, split by the brief writer; it builds against asm/${id} on our fork and opens no pull request upstream.`,
    ...(prior === undefined ? [] : [`After: ${ref(prior, repo)}`]), ...(section === '' ? [] : ['', section]), ''].join('\n')
  // Not through covered() in ticket.ts: a part names its parent's files, so the open parent would cover it.
  const url = wire.file(repo, title, body, labels(plan))
  addPart(db, { parent: plan.id, n, url, title, body, after })
  return url
}

/** Intake re-prices a plan from its issue's P label, so a part filed without one falls to the default. */
function labels(plan: PlanRow): string[] {
  return [...(plan.lane === null ? [] : [`lane:${plan.lane}`]), `P${String(plan.priority)}`]
}

/** A requested change on an assembled pull request, filed and queued as one more internal part on `asm/<parent>`; returns its plan. */
export function fixed(db: Db, root: string, parent: PlanRow, signal: SignalRow, wire: Wire): number {
  const n = partsOf(db, parent.id).length
  const id = String(parent.id)
  const title = `p${id}${letter(n)}: address ${signal.author}'s review on ${signal.repo}#${String(signal.pr)}`
  const body = `${words(signal)}\nInternal only: a fix of plan ${id}; it builds against asm/${id} on our fork and opens no pull request upstream.\n`
  // Not through covered() in ticket.ts: a part names its parent's files, so the open parent would cover it.
  const url = wire.file(homeOf(parent), title, body, labels(parent))
  addPart(db, { parent: parent.id, n, url, title, body, after: null })
  return made(db, root, parent, n, { url, title, body })
}

/** A part whose `After:` issue is closed is queued, once the plan of ours behind that issue has landed; `open` is every open issue number of `repo`. */
export function released(db: Db, root: string, repo: string, open: Set<number>): void {
  for (const row of releasable(db, repo).filter((r) => !open.has(r.after) && (r.on === null || landed(db, r.on)))) {
    const id = queue(db, root, planById(db, row.parent), row.n)
    if (id !== null) logged(db, { plan: id, kind: 'unblocked', actor: 'split', outcome: 'pass', message: `#${String(row.after)} closed`, pointer: null, run: null })
  }
}

/** A part's plan is the parent's in every setting but its issue: same pipe, target, lane, seat and priority; an outside parent has no lane or seat, so its part takes the machine lane's. */
function queue(db: Db, root: string, parent: PlanRow, n: number): number | null {
  const row = partAt(db, parent.id, n)
  if (row === undefined) return null
  if (row.plan !== null) return row.plan
  const held = planOfOrigin(db, row.url)
  if (held !== null) return linkPart(db, parent.id, n, held)
  return made(db, root, parent, n, row)
}

function made(db: Db, root: string, parent: PlanRow, n: number, row: { url: string; title: string; body: string }): number {
  const id = inheritedBy(db, root, parent.id, n, queuePart(db, parent, n, row.url, parent.lane ?? 'machine', parent.seat ?? LANE.machine.seat))
  logged(db, { plan: id, kind: 'filed', actor: 'split', outcome: 'pass', message: row.url, pointer: null, run: null })
  put(root, id, 'ask.md', preread(db, root, parent.id, `# ${row.title}\n\n${row.body}`))
  return id
}

function render(part: Part, n: number): string {
  return `${letter(n)}. ${part.title}\n**What:** ${part.what}\n**Why:** ${part.why}\n**When it ends:** ${part.ends}${part.measure === undefined ? '' : `\n${MEASURE} ${part.measure}`}`
}

/** The index of the part that part `n` waits on; null for `after: none` or when that part is a measure part. */
function waited(parts: Part[], n: number): number | null {
  const after = parts[n]?.after ?? 'none'
  const at = after === 'none' ? null : LETTERS.indexOf(after)
  return at === null || parts[at]?.measure !== undefined ? null : at
}

function letter(n: number): string {
  return LETTERS[n] ?? String(n)
}

/** The repo a part is filed on: the repo of ours its title opens with, else the parent's home. */
function repoOf(plan: PlanRow, part: Part): string {
  const [, owner, name] = OURS.exec(part.title) ?? []
  return owner === undefined || name === undefined ? homeOf(plan) : `${owner}/${name}`
}

function ref(url: string, on: string): string {
  const repo = url.split('/').slice(3, 5).join('/')
  return `${repo === on ? '' : repo}#${url.split('/').at(-1) ?? ''}`
}
