import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { map } from '../cli/map.ts'
import { type Fired, FOREGROUND, type Provider } from '../providers/kind.ts'
import { packet, real } from '../runner/index.ts'
import { reviewManifest, SYMBOLS_LEAD, type Bench } from '../runner/packet.ts'
import { load, seat, senior as discipline, tight, type Seat } from '../runner/rules.ts'
import { judge, loadReviews } from '../reviews/bench.ts'
import { coverage, type Gated } from '../reviews/package.ts'
import type { Finding, Judged, Note } from '../reviews/verdict.ts'
import { lastChecks } from '../store/checks.ts'
import { regated } from '../store/dispositions.ts'
import { logged, runLogged, sentRound, type Run } from '../store/events.ts'
import { type Db, LOCKED } from '../store/index.ts'
import { filesOf } from '../store/files.ts'
import { due, keep } from '../store/language-notes.ts'
import { profile } from '../store/profile.ts'
import { observed, wall } from '../store/lanes.ts'
import { briefed, builderRan, internal, type PlanRow } from '../store/plans.ts'
import { botBody, judgedTree } from '../store/ready.ts'
import { lastTranscript } from '../store/runs.ts'
import { byRun, opened, pending, searched, unfinished } from '../store/transcript.ts'
import { languageOfSeat, type Step } from '../templates/pr-path.ts'
import { parse } from '../rails/diff.ts'
import { claimed, estimate, formats, human, pointed, references, retitled, section, shape, split, TEMPLATE, wide, WIDE, type Part } from './brief.ts'
import { overlong, trim, trimmed } from './trim.ts'
import { mended } from './mend.ts'
import { repoOf } from './ready.ts'
import { precedented, reviewed } from './precedented.ts'
import { limitOf } from './size.ts'
import { handout, long, touched, type Handed } from './handout.ts'
import { fitted, PROMPT, tooLong } from './prompt.ts'
import { capped, enclosed, handover, type Handover } from './handover.ts'
import { symbolMap } from './symbols.ts'
import { early, targetOf } from './steps.ts'
import { install, missing, mode, modules, tools, unrewritten, type Mode } from './checks.ts'
import { handedBack, narrow } from './rails.ts'
import { classify } from './delta.ts'
import { commanded } from './command.ts'
import { unran } from './reproduced.ts'
import { answered, pinned } from './answered.ts'
import { inputs } from './output.ts'
import { looked } from './design.ts'
import { dropped } from './dropped.ts'
import { evidence } from './evidence.ts'
import { moded } from './moded.ts'
import { asked, blinded, findings, left, owed } from './findings.ts'
import { byHand } from './reroute.ts'
import { fenceFor, languageFor } from './route.ts'
import { staffedOn } from './reviewer.ts'
import { languages } from './split.ts'
import { wideWaived } from './waived.ts'
import { granted, harness, told } from './standing.ts'
import { gates, outsideLanguage } from './gates.ts'
import { contained, subprojects } from './loose.ts'
import type { Outcome } from './kind.ts'
import { landed } from './notes.ts'
import { fold } from './handled.ts'
import { COMMIT, commitMessage } from './push.ts'
import { carried, cloned, diffOf, diffSince, doneIds, drop, get, headSha, holds, MAIN, maybe, merging, move, narrowing, planDir, put, ruled, rulings, snapshot, srcDir } from './workspace.ts'
import { homeOf, kernelPlan } from './home.ts'
import { overruled, requested } from './signals.ts'
import { added } from './dependencies.ts'
import { live, lived } from './live.ts'
import { READ, SERVER, server, vendored } from './upstream.ts'
import { audit } from '../rails/completion-audit/index.ts'
import { retired } from '../rails/test-weakened/index.ts'

const FENCE = /^---\r?\n[\s\S]*?\r?\n---\s*$/m

export async function fireSeat(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider): Promise<Outcome> {
  if (step.step === 2 && maybe(root, plan.id, 'issue.md') === null) {
    return { outcome: 'pass', spans: [], note: `${step.runs}: no issue.md to build from; back to the brief`, rewind: 1 }
  }
  if (step.step === 2) { const held = (step.name === 'build' ? early(db, root, plan) : null) ?? vendored(db, root, plan.id) ?? added(db, root, plan.id); if (held !== null) return held }
  if (kernelPlan(plan)) install(srcDir(root, plan.id))
  const name = `step-${String(step.step)}.handback.md`
  const prev = maybe(root, plan.id, name)
  if (prev !== null) { put(root, plan.id, `step-${String(step.step)}.handback.prev.md`, prev); if (step.step === 2) fold(root, plan.id, prev) }
  if (step.step === 2 && prev !== null && handedBack(maybe(root, plan.id, 'refusal.md') ?? '') && carried(root, plan.id) === null && !sentRound(db, plan.id)) return repaired(db, root, plan, step, provider, prev)
  const issue = handed(rebuild(db, root, plan, prev), symbolSection(db, root, plan))
  const fired = await ran(db, root, plan, step, provider, issue, kernelPlan(plan))
  if (step.step === 2) marked(db, root, plan.id)
  put(root, plan.id, name, fired.text)
  const tokens = fired.usage.input + fired.usage.cache + fired.usage.output
  if (fired.ended !== 'completed') return exited(step, fired)
  const kept = await fenced(db, root, plan, step, provider, fired.text)
  if (typeof kept !== 'string') return kept
  return dropped(db, root, plan, step, kept) ?? moded(db, root, plan, step, kept) ?? empty(root, plan, step, kept)
    ?? { outcome: 'pass', spans: [], note: `${step.runs} exit 0, ${String(tokens)} tokens` }
}

function marked(db: Db, root: string, plan: number): void {
  const command = unfinished(lastTranscript(db, plan, 2))
  if (command === null) drop(root, plan, 'step-2.unfinished.md')
  else put(root, plan, 'step-2.unfinished.md', command)
}

/** A step-2 hand-back with no fence, or one whose YAML does not parse, is asked once for the fence alone. */
async function fenced(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider, text: string): Promise<string | Outcome> {
  if (step.step !== 2 || (FENCE.test(text) && audit(text, []).outcome === 'pass')) return text
  const before = diffOf(root, plan.id)
  const again = await ran(db, root, plan, step, provider, `# Your hand-back\n\n${text}\n\n${evidence(db, root, plan.id, before)}\n\nWrite only the closing \`---\` fence, with a \`done:\` row for each of ${doneIds(get(root, plan.id, 'issue.md')).join(', ')}. Edit no file. Run no command.`, kernelPlan(plan), false)
  if (again.ended !== 'completed') return exited(step, again)
  if (diffOf(root, plan.id) !== before) {
    return { outcome: 'refuse', spans: ['step-2.handback.md'], note: `${step.runs}: the fence re-ask edited the tree` }
  }
  const fence = FENCE.exec(again.text)?.[0]
  if (fence === undefined) return text
  const kept = `${text.replace(FENCE, '').trimEnd()}\n\n${fence}`
  put(root, plan.id, 'step-2.handback.md', kept)
  return kept
}

function empty(root: string, plan: PlanRow, step: Step, handback: string): Outcome | null {
  if (step.step !== 2 || FENCE.test(handback) || diffOf(root, plan.id).trim() !== '') return null
  const note = `${step.runs}: the build changed no file and handed back no fence; a file the ask removes goes under \`## Deleted\``
  return { outcome: 'refuse', spans: ['step-2.handback.md'], note }
}

/**
 * Step 1. The seat's reply is the brief, and the machine is what saves it: everything downstream reads
 * `issue.md` and so works from the brief; only the builder also gets what ask.md gained since (`ruled`). A plan a builder has already run on keeps
 * the ticket it was built against, whatever its shape, and a brief that still passes stands, so the
 * contract the reviewers read does not move under them between rebuild rounds. A maintainer's change request is the exception.
 */
export async function fireBrief(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider): Promise<Outcome> {
  const ticket = maybe(root, plan.id, 'issue.md')
  if (ticket === null && maybe(root, plan.id, 'ask.md') === null) return { outcome: 'needs_ceo', spans: ['ask.md'], note: `plan ${String(plan.id)} has no ask.md or issue.md: write the ask to ask.md, then cf retry ${String(plan.id)}` }
  const held = ruled(root, plan.id) === null || builderRan(db, plan.id) ? byHand(step.runs, ticket) : null
  if (held !== null || (ticket !== null && builderRan(db, plan.id) && !requested(ruled(root, plan.id) ?? ''))) return held ?? stands()
  const saved = split(maybe(root, plan.id, 'split.md') ?? '')
  if (saved !== null) return splitting(step, saved)
  const ask = overruled(askOf(root, plan.id))
  const src = srcDir(root, plan.id)
  if (ticket !== null && ruled(root, plan.id) === null && shape(unran(ticket), ask, src, !internal(plan)) === null) return stands()
  const pin = pinned(root, plan.id, step, ask)
  if (pin !== null) return pin
  const { fired, cut } = await written(db, root, plan, step, provider, ask, src)
  drop(root, plan.id, 'brief.refused.md')
  const stop = fired.ended === 'completed' ? instead(step.runs, fired.text) : exited(step, fired)
  if (stop !== null) return stop
  const text = mended(retitled(fired.text, ask, !internal(plan)), ask, src)
  const brief = answered(root, plan, step, text, src)
  if (typeof brief !== 'string') return brief
  const refused = (cut === null ? null : trimmed(cut, text)) ?? shape(text, ask, src, !internal(plan))
  const reply = refused === null ? languages(plan, text) ?? text : text
  const parts = split(reply)
  if (parts !== null) {
    put(root, plan.id, 'split.md', reply)
    return splitting(step, parts)
  }
  const over = refused === null && !wideWaived(root, plan.id) ? oversized(db, plan, text) : null
  if (refused !== null || over !== null) put(root, plan.id, 'brief.refused.md', text)
  if (refused !== null) return { outcome: 'refuse', spans: [refused.span], note: `${step.runs}: ${refused.reason}` }
  if (over !== null) return { outcome: 'refuse', spans: ['brief.wide'], note: `${step.runs}: ${over}, so answer with the split fence` }
  briefed(db, plan.id, human(text))
  put(root, plan.id, 'issue.md', brief)
  put(root, plan.id, 'ask.briefed.md', get(root, plan.id, 'ask.md'))
  const message = commitMessage(root, plan)
  if (message !== null) put(root, plan.id, COMMIT, message)
  drop(root, plan.id, 'refusal.md')
  drop(root, plan.id, 'question.sha')
  return byHand(step.runs, text) ?? { outcome: 'pass', spans: [], note: `${step.runs}: brief written` }
}

/** What the brief seat's reply ends in place of a brief: an allow-listed command to run, or a claimed ask held with its evidence. */
function instead(runs: string, reply: string): Outcome | null {
  const line = commanded(reply)
  if (line !== null) return { outcome: 'pass', spans: [], note: `${runs}: ${line}`, command: line }
  const evidence = claimed(reply)
  return evidence === null ? null : { outcome: 'needs_ceo', spans: [], note: `${runs}: claimed: ${evidence}` }
}

async function written(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider, ask: string, src: string): Promise<{ fired: Fired; cut: string | null }> {
  const last = maybe(root, plan.id, 'brief.refused.md')
  const lines = last === null || maybe(root, plan.id, 'refusal.md') === null || oversized(db, plan, last) !== null ? null : overlong(last, ask, src, !internal(plan))
  return { fired: await ran(db, root, plan, step, provider, last === null || lines === null ? again(db, root, plan.id, ask) + store(root, plan) + seams(root, plan.seat) + precedented(db, root, plan) + formats(ask) + long(src) + (wideWaived(root, plan.id) ? '' : wideAsk(ask)) : trim(last, lines), false, lines === null), cut: lines === null ? null : last }
}

function oversized(db: Db, plan: PlanRow, brief: string): string | null {
  const width = wide(brief)
  if (width !== null) return `the brief touches ${String(width)} files besides tests; past ${String(WIDE)} it is more than one job`
  if (internal(plan)) return null
  const repo = repoOf(db, plan)
  const lines = estimate(brief)
  if (repo === null || lines === null) return null
  const limit = limitOf(db, repo)
  return lines > limit ? `the brief estimates ${String(lines)} lines besides tests and generated files; past ${repo}'s ${String(limit)} it is more than one job` : null
}

/** Only the ask's own text counts: a part carrying a wide parent's ticket told to split again would loop. */
function wideAsk(ask: string): string {
  const lines = ask.split('\n')
  const parent = lines.findIndex((l) => l === '## Parent ticket' || l === '## Parent comments')
  const width = wide((parent === -1 ? lines : lines.slice(0, parent)).join('\n'))
  return width === null ? '' : `\n\n# More than one job\n\nThe ask names ${String(width)} files besides tests under \`## Files\`; past ${String(WIDE)} it is more than one job: answer with the split fence and write no brief.\n`
}

/** The answer is kept until it is filed, so a `gh` that fails half way does not buy a second brief. */
function splitting(step: Step, parts: Part[]): Outcome {
  return { outcome: 'pass', spans: [], note: `${step.runs}: ${String(parts.length)} jobs, not one`, parts }
}

function stands(): Outcome {
  return { outcome: 'pass', spans: [], note: 'the brief stands' }
}

function again(db: Db, root: string, plan: number, ask: string): string {
  const refusal = maybe(root, plan, 'refusal.md')
  const last = maybe(root, plan, 'brief.refused.md')
  const asked = `${ask}\n\n${TEMPLATE}`
  if (refusal === null) return `${asked}${lastQuestion(db, root, plan)}`
  if (last === null) return `${asked}\n# Refused — write the whole brief again, fixing this\n\n${refusal}`
  return `${asked}\n# Your last brief\n\n${last}\n# Refused — fix what this names, keep every other line\n\n${refusal}`
}

/** `cf return` recut the checkout from today's main, which holds `question.sha` as an ancestor. */
function lastQuestion(db: Db, root: string, plan: number): string {
  const question = maybe(root, plan, 'question.prev.md')
  const sha = maybe(root, plan, 'question.sha')?.trim()
  const src = srcDir(root, plan)
  if (question === null || sha === undefined || !holds(src, sha)) return ''
  const paths = [...new Set(opened(lastTranscript(db, plan, 1)).map((path) => relative(src, path)))]
    .filter((path) => path !== '' && !path.startsWith('..'))
  if (paths.length === 0) return ''
  const incoming = new Set(merging(src, sha, MAIN).incoming)
  const rows = paths.map((path) => `- ${path} — ${incoming.has(path) ? 'changed on main since' : 'unchanged'}`)
  return `\n# Your last question\n\n${question}\n# Files you opened last time\n\n${rows.join('\n')}\n`
}

/** Loupe reads cf.db, so its brief writer may read the machine's schema and CLI, read-only. */
export function machineReads(root: string, plan: PlanRow, seat: string): string[] {
  return plan.lane === 'loupe' && seat === 'brief_writer' ? [join(root, 'schema'), join(root, 'cli')] : []
}

/** Dashboard jobs run side by side, so each section keeps to its own files. */
const DASHBOARD = '\n# Dashboard layout\n\nEach dashboard section owns its files: a view in `Atelier/Views/Dashboard/`, its query as an extension on `DashboardSource` in `Atelier/Services/Dashboard/`, its models in `Atelier/Models/Dashboard/`, and its tests in `AtelierTests/Dashboard/`. A new table, chart or row gets new files there; only `Atelier/Views/DashboardView.swift` composes the sections, with one line per section. Do not add dashboard state or queries to `CFQueueStore`, and do not put a new section in another section\'s files.\n'

function store(root: string, plan: PlanRow): string {
  const [schema, cli] = machineReads(root, plan, 'brief_writer')
  if (schema === undefined || cli === undefined) return ''
  return `\n\n# The machine's store\n\nAtelier reads the machine's cf.db. Its tables are defined in \`${schema}/*.sql\` (later files alter earlier ones) and the \`cf\` commands in \`${cli}/\`. Read them for column names and values; you may not write there.\n${DASHBOARD}`
}

function seams(root: string, seat: string | null): string {
  const path = seat === null ? null : join(root, 'seats', seat, 'prompt.md')
  const body = path === null || !existsSync(path) ? '' : section(readFileSync(path, 'utf8'), '## Seams').trim()
  return body === '' ? '' : `\n\n# Seams\n\n${body}\n`
}

/** A plan with no `ask.md` carries its ask as `issue.md`, the name the brief takes over. */
function askOf(root: string, plan: number): string {
  return maybe(root, plan, 'ask.md') ?? move(root, plan, 'issue.md', 'ask.md')
}

export async function ran(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider,
  issue: string, ours: boolean, checkout = true, out?: string, cwd?: string): Promise<Fired> {
  load(db, root)
  const { manifest, prompt, hash } = seat(root, step.runs, step.mode)
  const src = cwd ?? srcDir(root, plan.id)
  const spec = languageOfSeat(step.runs) === null ? tight(root) : `${tight(root)}\n\n${discipline(root)}`
  const tmp = checkout && languageOfSeat(step.runs) !== null ? real(join(planDir(root, plan.id), 'scratch')) : null
  if (tmp !== null) mkdirSync(tmp, { recursive: true })
  const fence = [...fenceFor(db, plan.id, manifest.write_paths, maybe(root, plan.id, 'issue.md') ?? ''), ...(tmp === null ? [] : [tmp])]
  const rules = prompt + noteSection(db, root, plan, step) + (step.step === 2 ? told(homeOf(plan)) : '') + (tmp === null ? ''
    : `\n\nWrite throwaway scripts and timers under $TMPDIR, never in the checkout or /tmp. $TMPDIR is ${tmp}: name it by that path, since a command holding $ is refused.`)
  const built = packet(manifest, rules, spec, issue, src,
    transcriptOf(root, plan.id, step.step), ours,
    cwd !== undefined ? [cwd] : out === undefined ? fence : step.runs === 'measurer' ? [...fence, out] : [out])
  const staffing = staffedOn(db, root, plan, step.step)
  const atlas = checkout ? map(src) : ''
  const sent = checkout ? {
    ...built, ...(step.runs === 'brief_writer' ? { tools: [...built.tools, READ], servers: { [SERVER]: server(db, plan.id) } } : step.step === 2 ? { tools: [...new Set([...built.tools, ...granted(maybe(root, plan.id, 'issue.md') ?? ''), ...harness(homeOf(plan))])] } : {}),
    prompt: `${atlas}\n\n${built.prompt}`,
    wall: wall(db),
    ...(tmp === null ? {} : { env: { ...FOREGROUND, TMPDIR: tmp } }),
    reads: [...new Set([...machineReads(root, plan, step.runs), ...inputs(root, plan.id), ...(out === undefined ? [] : [out]), ...(tmp === null ? [] : [tmp])])],
  } : { ...built, tools: [], wall: wall(db) }
  if (Buffer.byteLength(sent.prompt, 'utf8') > PROMPT) return tooLong(atlas, spec + rules, issue, built.transcript)
  const fired = await provider.fire(sent)
  recorded(db, plan.id, step.step, step.runs, hash, provider.name, manifest, fired, step.mode, staffing)
  observed(db, fired.limits)
  return fired
}

/** The turn has no tool to look with, so the diff is the only place it finds a real `path:line`. */
async function repaired(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider, prev: string): Promise<Outcome> {
  const { manifest, prompt, hash } = seat(root, step.runs, 'handback')
  const low = { ...manifest, effort: 'low' as const }
  const issue = `# Refused\n\n${get(root, plan.id, 'refusal.md')}\n\n# Your hand-back\n\n${prev}\n\n${evidence(db, root, plan.id, diffOf(root, plan.id))}`
  const fired = await provider.fire({ ...packet(low, prompt, tight(root), issue, srcDir(root, plan.id), transcriptOf(root, plan.id, 2), false, [join(planDir(root, plan.id), 'step-2.handback.md')]), tools: [], wall: wall(db) })
  recorded(db, plan.id, 2, step.runs, hash, provider.name, low, fired, 'handback', staffedOn(db, root, plan, 2))
  observed(db, fired.limits)
  put(root, plan.id, 'step-2.handback.md', fired.text)
  return fired.ended === 'completed' ? { outcome: 'pass', spans: [], note: `${step.runs}: hand-back repaired, no rebuild` } : exited(step, fired)
}

export function recorded(db: Db, plan: number, step: number, name: string, hash: string, provider: Provider['name'],
  manifest: Seat, fired: Fired, mode?: Run['mode'], staffed?: string): void {
  const id = runLogged(db, { plan, step, seat: name, rule_hash: hash, provider, model: manifest.model,
    effort: manifest.effort, exit: fired.exit, fired, mode, staffed })
  const named = byRun(db, id, fired.transcript_path)
  if (name === 'fetcher' && searched(named)) logged(db, { plan, kind: 'fetcher.websearch', actor: 'fetcher', outcome: 'pass', message: 'WebSearch', pointer: null, run: id })
}

function exited(step: Step, fired: Fired): Outcome {
  return { outcome: 'refuse', spans: [fired.stop_reason ?? 'seat.exit'], note: `${step.runs} ${fired.ended}` }
}

/**
 * The builder's packet: the brief and the text of the files it lists; on a rebuild, the spans the
 * refusal named, the rows its last hand-back claimed, the builder's own diff so far, and the text of only
 * the files those touch. After a re-cut from main the diff is the one carried across and the files are main's,
 * so the packet says to re-apply rather than to carry on: the builder is looking at a tree that has none
 * of its work in it.
 */
function rebuild(db: Db, root: string, plan: PlanRow, prev: string | null): string {
  const src = srcDir(root, plan.id)
  const ruling = ruled(root, plan.id)
  const issue = get(root, plan.id, 'issue.md') + rulings(root, plan.id) + (ruling === null ? '' : `\n\n# What the ask holds beyond this brief\n\n${ruling.trim()}`) + findings(db, root, plan.id, src) + owed(root, plan.id) + asked(db, plan.id)
  const refusal = maybe(root, plan.id, 'refusal.md')
  const rows = lastRows(prev)
  if (refusal === null) return handed(`${issue}${rows}`, handout(src, listed(db, plan.id, issue)))
  const diff = diffOf(root, plan.id)
  if (stopped(refusal) && carried(root, plan.id) === null) return resumed(db, src, plan.id, `${issue}${rows}`, diff)
  const again = `${issue}\n\n# Refused — rebuild only these spans\n\n${refusal}${rows}`
  const files = handout(src, touched(diff, refusal))
  return handed(diff.trim() === '' ? again : `${again}\n\n${fitted(`# ${headed(root, plan.id)}`, diff, again + files)}`, files)
}

/** A build the wall or an exit cut short was never judged: the refusal names the stop, not a fault in the work. */
export function stopped(refusal: string): boolean {
  return /^step \d+ build refused by \S+\n\n\S+ stopped\n/.test(refusal)
}

/**
 * The work a stopped fire left in the tree is kept, and the next fire is told so: it is handed what it
 * has not written yet, not the files it already changed, so it finishes instead of starting over.
 */
function resumed(db: Db, src: string, plan: number, issue: string, diff: string): string {
  const listing = listed(db, plan, issue)
  if (diff.trim() === '') return handed(issue, handout(src, listing))
  const done = new Set(parse(diff).map((f) => f.path))
  const left = filesOf(db, plan).map((f) => f.path).filter((p) => !done.has(p))
  const rest = left.length === 0 ? '' : ` Not written yet: ${left.map((p) => `\`${p}\``).join(', ')}.`
  const head = '# Your last fire stopped before it finished\n\nThe diff below is your work so far and the checkout holds it. '
    + `Keep it: do not re-read or rewrite what it holds. Finish what is left.${rest} Answer every D row the diff does not answer yet.`
  const files = handout(src, listing.filter((f) => !done.has(f.path)))
  return handed(`${issue}\n\n${fitted(head, diff, issue + files)}`, files)
}

/** The rows the last fence claimed: a rebuild's own fence answers every case, not only the ones it touched. */
function lastRows(prev: string | null): string {
  const done = /^---\r?\n[\s\S]*?^(done:[\s\S]*?)\r?\n---\s*$/m.exec(prev ?? '')?.[1]
  return done === undefined ? '' : `\n\n# Your last hand-back — carry these rows forward, updating the ones you rebuild\n\n${done}\n`
}

function headed(root: string, plan: number): string {
  return carried(root, plan) === null
    ? 'Your diff so far'
    : 'Main moved and your work conflicted with it, so the checkout was cut again from main — '
      + 'the files below are main\'s and hold none of your work. Re-apply this diff onto them'
}

/** The brief's files from the store, a new one left out, each with the lines the brief points it at. */
function listed(db: Db, plan: number, issue: string): Handed[] {
  const lines = pointed(issue)
  return filesOf(db, plan).filter((f) => !f.is_new).flatMap((f): Handed[] => {
    const at = lines.filter((l) => l.path === f.path)
    return at.length === 0 ? [{ path: f.path, line: null }] : at
  })
}

function handed(issue: string, files: string): string {
  return files === '' ? issue : `${issue}\n\n${files}`
}

/** The verdict and the notes beside it. */
interface Round {
  outcome: Outcome
  notes: Note[]
}

async function fireReview(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider): Promise<Round> {
  loadReviews(db, root)
  const manifest = reviewManifest(root, step.runs)
  const src = srcDir(root, plan.id)
  const issue = get(root, plan.id, 'issue.md')
  if (manifest.gate === 'review') live(root, plan, diffOf(root, plan.id))
  const input: Bench = manifest.gate === 'blind_review' ? blind(db, root, plan) : {
    repo: src,
    issue: issue + rulings(root, plan.id) + (manifest.gate === 'senior_review' ? removedTests(root, plan.id) : ''),
    diff: diffOf(root, plan.id),
    ...(cloned(src) ? { tree: snapshot(src) } : {}),
    ...(internal(plan) && maybe(root, plan.id, 'step-2.handback.md') !== null ? { handback: get(root, plan.id, 'step-2.handback.md') } : {}),
    ...outside(db, root, plan, src),
    ...(manifest.gate === 'senior_review' ? referenced(src, issue) : {}),
    ...(manifest.gate === 'senior_review' ? reviewed(db, plan) : {}),
    ...checked(db, root, plan, src, diffOf(root, plan.id)),
    ...(manifest.reads_verdict ? { verdict: priorVerdict(root, plan.id) } : {}),
    ...(manifest.gate === 'review' ? senior(db, step.seat, plan.id) : {}),
    ...(manifest.gate === 'senior_review' && cloned(src) ? greptile(db, plan.id, headSha(src)) : {}),
    ...rounds(db, root, plan.id, step.step),
  }
  const as = step.mode === 'review' && internal(plan) === (step.seat === 'typescript_specialist') ? step.seat : undefined
  try {
    const fire = (): ReturnType<typeof judge> => judge(db, root, step.runs, plan.id, input, provider, transcriptOf(root, plan.id, step.step), as, staffedOn(db, root, plan, step.step))
    const { verdict, outcome } = await fire().catch((error: unknown) => { if (String(error).includes(LOCKED)) throw error; return fire() })
    if (outcome.outcome === 'pass') regated(db, plan.id, step.step, verdict, input.prior, input.tree)
    put(root, plan.id, `step-${String(step.step)}.verdict.md`, verdictText(outcome))
    left(root, plan.id, outcome)
    if (outcome.outcome === 'pass' && input.tree !== undefined) put(root, plan.id, `step-${String(step.step)}.passed.diff`, input.diff)
    const asked = outcome.outcome === 'needs_ceo' && outcome.message !== '' ? `: ${outcome.message.replace(/\s+/g, ' ')}` : ''
    return {
      outcome: { outcome: outcome.outcome, spans: outcome.spans, note: `${step.runs} ${outcome.outcome}${asked}`, message: outcome.message },
      notes: outcome.notes,
    }
  } catch (error) {
    const note = error instanceof Error ? error.message : String(error)
    if (note.includes(LOCKED)) throw error
    return { outcome: { outcome: 'refuse', spans: ['reviewers.verdict_fence'], note: `${step.runs} ${note}` }, notes: [] }
  }
}

function removedTests(root: string, plan: number): string {
  const block = retired(maybe(root, plan, 'removed-tests.md') ?? '', maybe(root, plan, 'step-2.handback.md') ?? '')
  return block === '' ? '' : `\n\n# Removed tests\n\n${block}`
}

function landable(db: Db, plan: PlanRow, step: Step, notes: Note[]): Note[] {
  const language = notes.filter((n) => n.kind === 'language')
  for (const n of language) {
    logged(db, { plan: plan.id, kind: 'note', actor: step.runs, outcome: 'pass', message: `language: ${n.why}`, pointer: `${n.file}:${String(n.line)}`, run: null })
  }
  if (step.verdict_gate === 'senior_review') keep(db, plan.id, step.seat, language)
  return notes.filter((n) => n.kind !== 'language')
}

export async function fireLanded(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider): Promise<Outcome> {
  const also = internal(plan) ? undefined : step.outside
  if (also !== undefined) await judge(db, root, also, plan.id, blind(db, root, plan), provider, transcriptOf(root, plan.id, step.step))
    .then((j) => { blinded(db, root, plan.id, j) }).catch((error: unknown) => logged(db, { plan: plan.id, kind: step.name, actor: also, outcome: 'refuse', message: String(error), pointer: null, run: null }))
  const { outcome, notes: all } = await fireReview(db, root, plan, step, provider)
  const notes = landable(db, plan, step, all)
  const done = outcome.outcome === 'pass' && notes.length > 0 ? landed(db, root, plan, step, notes) : outcome
  return step.design === true && done.outcome === 'pass' ? looked(db, root, plan, provider) : done
}

/** On someone else's repository the reviewer is handed its footing instead of reading for it. */
function outside(db: Db, root: string, plan: PlanRow, src: string): Handover {
  const base = maybe(root, plan.id, 'base.sha')
  if (internal(plan) || base === null || !cloned(src)) return {}
  return { ...handover(src, base.trim()), ...symbolsOf(db, root, plan, src) }
}

/** A blind reviewer reads the change as the upstream maintainer would: no issue, brief or rulings. */
export function blind(db: Db, root: string, plan: PlanRow): Bench {
  const src = srcDir(root, plan.id)
  return { repo: src, diff: diffOf(root, plan.id), ...(cloned(src) ? { tree: snapshot(src) } : {}), ...outside(db, root, plan, src) }
}

function symbolsOf(db: Db, root: string, plan: PlanRow, src: string): Pick<Handover, 'symbols'> {
  const base = maybe(root, plan.id, 'base.sha')
  const target = targetOf(db, plan)
  if (internal(plan) || base === null || target === null || !cloned(src)) return {}
  const symbols = capped(symbolMap(root, target.repo, src, base.trim()))
  return symbols === undefined ? {} : { symbols }
}

function symbolSection(db: Db, root: string, plan: PlanRow): string {
  const { symbols } = symbolsOf(db, root, plan, srcDir(root, plan.id))
  return symbols === undefined ? '' : `# Symbols at the branch base\n\n${SYMBOLS_LEAD}\n\n${symbols}`
}

function noteSection(db: Db, root: string, plan: PlanRow, step: Step): string {
  const repo = step.step === 2 && !internal(plan) ? repoOf(db, plan) : null
  const notes = repo === null ? [] : profile(root, repo)?.notes ?? []
  return repo === null || notes.length === 0 ? '' : `\n\n# Notes on ${repo}\n\n${notes.map((n) => `- ${n}`).join('\n')}`
}

function referenced(src: string, issue: string): Pick<Bench, 'reference'> {
  const text = handout(src, references(issue))
  return text === '' ? {} : { reference: text }
}

/**
 * Step 3 already ran the checkout's own checks on this diff, or its language's gates;
 * the reviewer is told so rather than reasoning its way to it. Read off the rail's row, never re-run, and
 * only while the diff is the one it judged.
 */
export function checked(db: Db, root: string, plan: PlanRow, src: string, diff: string): { checks?: string } {
  const ran = gated(db, root, plan, src, diff)
  const finish = Object.values(profile(root, repoOf(db, plan) ?? '')?.finish ?? {}).map((argv) => ({ language: 'finish', dir: '', command: argv.join(' '), ...(missing(src, argv) ? { outcome: 'skipped' as const } : {}) }))
  const row = ran === null ? null : lived(root, plan, diff)
  const checks = coverage(ran === null ? [] : [...ran, ...finish, ...(row === null ? [] : [row])], diff)
  if (checks === undefined) return {}
  return { checks: row?.outcome === 'fail' ? `${checks}\n\nLive run output:\n\n${row.output}` : checks }
}

const LANGUAGE: Partial<Record<Mode, string>> = { npm: 'typescript', xcodebuild: 'swift', gradle: 'kotlin' }

const TOOL: Record<string, string> = { forge: 'solidity', node: 'web', npm: 'typescript' }

function gated(db: Db, root: string, plan: PlanRow, src: string, diff: string): Gated[] | null {
  const row = lastChecks(db, plan.id)
  if (row?.outcome !== 'pass' || row.subject_digest !== createHash('sha256').update(unrewritten(root, plan.id, diff)).digest('hex')) return null
  const read = profile(root, repoOf(db, plan) ?? '')
  const language = read?.rails?.checks !== undefined ? LANGUAGE[mode(src)] : undefined
  if (language === undefined) {
    const outside = outsideLanguage(languageFor(db, plan, src, false))
    const listed = internal(plan) ? tools(src, read?.commands ?? {}, parse(diff).map((f) => f.path)) : []
    if (outside === null || listed.length > 0) return listed.map(([, args, bin]) => ({ language: TOOL[bin] ?? 'python', dir: '', command: [bin, ...args].join(' ') }))
    return gates(src, { language: outside, files: filesOf(db, plan.id).map((f) => f.path), ...(internal(plan) && plan.target_id === null ? { ours: true as const } : {}) }, [], parse(diff).map((f) => f.path))
      .map((g) => ({ language: g.language ?? outside, dir: g.dir, command: [g.bin, ...g.args].join(' ') }))
  }
  const paths = parse(diff).map((f) => f.path)
  const scope = contained(src, paths) ? 'no tests: the diff sits in its python subprojects'
    : narrow(db, plan, read?.rails?.checks === 'ci').length > 0 ?'the tests this plan\'s files reach' : 'the whole suite'
  const rows = [...subprojects(src, paths), ...modules(src, paths)].map((g) => ({ language: g.language ?? 'python', dir: g.dir, command: [g.bin, ...g.args].join(' ') }))
  return [{ language, dir: '', command: `every script the checkout names (${mode(src)}, ${scope})` }, ...rows]
}

function senior(db: Db, seat: string, plan: number): Pick<Bench, 'language'> {
  const notes = due(db, seat, plan)
  return notes.length === 0 ? {} : { language: notes.map((n) => `- ${n.file}:${String(n.line)} ${n.why}: ${n.old} → ${n.new}`).join('\n') }
}

function greptile(db: Db, plan: number, head: string): Pick<Bench, 'bot'> {
  const bot = botBody(db, plan, head)
  return bot === null ? {} : { bot }
}

/** From a reviewer's second round on: the verdict it wrote last round, the refusal that sent the build back, and what the tree did since the one it judged. */
function rounds(db: Db, root: string, plan: number, step: number): Pick<Bench, 'prior' | 'refusal' | 'since' | 'narrowing'> {
  const last = maybe(root, plan, `step-${String(step)}.verdict.md`)
  if (last === null) return {}
  const refusal = maybe(root, plan, 'refusal.md')
  const prior = { prior: last, ...(refusal === null ? {} : { refusal }) }
  const tree = judgedTree(db, plan, step)
  const src = srcDir(root, plan)
  if (tree === null || !holds(src, tree)) return prior
  // Before enclosed(): diffSince's `add -A --intent-to-add` is what puts new files in enclosed()'s diff.
  const plain = diffSince(src, tree)
  const paths = narrowing(src, tree, get(root, plan, 'base.sha').trim())
  const { mode, why } = classify(maybe(root, plan, `step-${String(step)}.passed.diff`), plain, paths.changed)
  put(root, plan, `step-${String(step)}.mode`, `${mode}: ${why}\n`)
  return mode === 'full' ? prior : { ...prior, since: enclosed(src, tree) ?? plain, narrowing: paths }
}

function transcriptOf(root: string, plan: number, step: number): string {
  return pending(planDir(root, plan), `step-${String(step)}`)
}

/** Step 5 is the second reviewer reading the first one's verdict. */
function priorVerdict(root: string, plan: number): string {
  return maybe(root, plan, 'step-4.verdict.md') ?? 'the first reviewer left no verdict'
}

function verdictText(v: Judged): string {
  const defect = v.defect_class === null ? '' : `class: ${v.defect_class}\n`
  return `---\noutcome: ${v.outcome}\n${defect}spans:\n${v.findings.map(entry).join('\n')}\n---\n\n${v.message}\n`
}

/** A plain finding is the bare span; a cosmetic one carries its kind and fix. */
function entry(f: Finding): string {
  if (f.kind === 'real' && f.fix === null) return `  - ${f.span}`
  return `  - span: ${f.span}\n    kind: ${f.kind}\n    fix: ${JSON.stringify(f.fix)}`
}
