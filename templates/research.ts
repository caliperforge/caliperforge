import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { scoredSuite } from '../cli/bench.ts'
import { gh, type Read } from '../cli/gh.ts'
import type { Provider } from '../providers/kind.ts'
import { loadReviews, specHash } from '../reviews/bench.ts'
import { read } from '../reviews/verdict.ts'
import { benchPacket, CAP_MAX, spec } from '../runner/packet.ts'
import { npm, type Run as Npm } from '../sequencer/checks.ts'
import type { Outcome } from '../sequencer/kind.ts'
import { exited, jobRun, launched, RUN } from '../sequencer/long-job.ts'
import { granted } from '../sequencer/output.ts'
import { prose } from '../sequencer/prose.ts'
import { WIRE, type Wire } from '../sequencer/push.ts'
import { ran } from '../sequencer/seat.ts'
import { get, headSha, maybe, planDir, put, srcDir, titleOf } from '../sequencer/workspace.ts'
import { logged, runLogged } from '../store/events.ts'
import { posts, proofed } from '../store/desk.ts'
import type { Db } from '../store/index.ts'
import { get as setting, observed, wall } from '../store/lanes.ts'
import { originRef, type PlanRow } from '../store/plans.ts'
import { budget, refusalRows } from '../store/refusals.ts'
import { transcripts } from '../store/runs.ts'
import { byRun, outputs, pending } from '../store/transcript.ts'
import { labelled, measured as ownMeasure, said, unasked } from './asked.ts'
import { copied, scratched } from './copied.ts'
import { folderOf, work } from './folder.ts'
import { installed } from './installed.ts'
import { DEFAULT_BUILDER, type Step } from './pr-path.ts'
import { jobOut, rig, rigged } from './rig.ts'
import { planted } from './rooted.ts'
import { ruling } from './ruling.ts'
import { unbuilt } from './unbuilt.ts'
import { verified, type Ran } from './verified.ts'

export { unasked, work }

export const FENCE = /(?:^|\n)(?:```\w*\n)?---[ \t]*\n(sources:[\s\S]*?)\n---[ \t]*(?:\n```[ \t]*)?\s*$/

const NEEDS = /(?:^|\n)(?:```\w*\n)?---[ \t]*\noutcome:[ \t]*(needs_run|needs_build)[ \t]*\n(?:reason:[ \t]*(.*)\n)?---[ \t]*(?:\n```[ \t]*)?\s*$/

const MOVING = /^(https?:\/\/(?:github\.com\/[^/]+\/[^/]+\/(?:blob|commits)|raw\.githubusercontent\.com\/[^/]+\/[^/]+|api\.github\.com\/repos\/[^/]+\/[^/]+\/(?:commits|git\/trees))\/)(main|master|HEAD)(?=[/?#]|$)/

const REPO = /^https?:\/\/[^/]+\/(?:repos\/)?([^/]+\/[^/]+)/

const Commits = z.array(z.object({ sha: z.string() }))

const KEYS = ['fetched_at', 'quote', 'claim', 'command', 'commit']

const Url = z.object({
  url: z.string().trim().min(1),
  fetched_at: z.string(),
  quote: z.string().nullish(),
  claim: z.string(),
})

const Run = z.object({
  run: z.object({ command: z.string().trim().min(1), commit: z.string().trim().min(1), quote: z.string().nullish(), claim: z.string() }),
})

/** Picked by its `run:` key: a union would name a broken entry `Invalid input` instead of the field it lacks. */
const Entry = z.unknown().transform((entry, ctx) => {
  const got = (typeof entry === 'object' && entry !== null && 'run' in entry ? Run : Url).safeParse(entry)
  for (const issue of got.error?.issues ?? []) ctx.addIssue({ ...issue })
  return got.data ?? z.NEVER
})

const Sources = z.object({ sources: z.array(Entry) })

export type Source = { url: string; fetched_at: string; quote: string; claim: string } | { run: { command: string; commit: string; quote: string; claim: string } }

const plain = (s: Source): { quote: string; claim: string } => 'run' in s ? s.run : s

const named = (s: Source): string => 'run' in s ? `\`${s.run.command}\` at ${s.run.commit}` : s.url

function fenced(reply: string): { data: z.infer<typeof Sources> } | { why: string } {
  const body = FENCE.exec(reply)?.[1]
  if (body === undefined) return { why: 'the reply does not close with `---`, `sources:`, its entries, `---`' }
  const parsed = prose(body, KEYS)
  if (parsed === null) {
    const lines = body.split('\n')
    const i = lines.findIndex((line, n) => prose([...lines.slice(0, n), line].join('\n'), KEYS) === null)
    return { why: `line ${String(i + 1)}: ${lines[i] ?? ''}` }
  }
  const got = Sources.safeParse(parsed)
  return got.success ? { data: got.data } : { why: got.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') }
}

function pin(db: Db, plan: PlanRow, { url, fetched_at }: { url: string; fetched_at: string }, ref: string, read: Read): string | null {
  try {
    const [commit] = Commits.parse(read(['api', `repos/${REPO.exec(url)?.[1] ?? ''}/commits?sha=${ref}&until=${fetched_at}&per_page=1`]))
    return commit === undefined ? null : url.replace(MOVING, `$1${commit.sha}`)
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    logged(db, { plan: plan.id, kind: 'research.unpinned', actor: 'research', outcome: 'refuse', message: `${url}: ${why}`, pointer: null, run: null })
    return null
  }
}

function vetted(db: Db, plan: PlanRow, reply: string, read: Read): Outcome | { sources: Source[]; reply: string } {
  const got = fenced(reply)
  if ('why' in got) return { outcome: 'refuse', spans: ['researcher.fence'], note: `researcher reply has no valid sources fence: ${got.why}` }
  const unquoted = got.data.sources.filter((s) => (('run' in s ? s.run.quote : s.quote) ?? '').trim() === '').map((s) => 'run' in s ? s.run.command : s.url)
  if (unquoted.length > 0) return { outcome: 'refuse', spans: ['researcher.unquoted'], note: `no quote for ${unquoted.join(', ')}` }
  const looked = got.data.sources.flatMap((s) => 'url' in s ? [s] : []).flatMap((s) => {
    const ref = MOVING.exec(s.url)?.[2]
    return ref === undefined ? [] : [{ old: s.url, pinned: pin(db, plan, s, ref, read) }]
  })
  const failed = looked.filter((l) => l.pinned === null).map((l) => l.old)
  if (failed.length > 0) return { outcome: 'refuse', spans: ['research.moving_ref'], note: `moving ref in ${failed.join(', ')}` }
  const pins = new Map(looked.flatMap((l) => l.pinned === null ? [] : [[l.old, l.pinned] as const]))
  for (const [old, pinned] of pins) logged(db, { plan: plan.id, kind: 'research.pinned', actor: 'research', outcome: 'pass', message: `${old} → ${pinned}`, pointer: null, run: null })
  return { sources: got.data.sources.map((s) => 'url' in s ? { ...s, url: pins.get(s.url) ?? s.url } : s) as Source[],
    reply: [...pins].reduce((text, [old, pinned]) => text.split(old).join(pinned), reply) }
}

export function sourced(db: Db, root: string, plan: PlanRow, reply: string, read: Read = gh): Outcome & { reply?: string } {
  const got = vetted(db, plan, reply, read)
  if ('outcome' in got) return got
  put(root, plan.id, 'sources.json', JSON.stringify(got.sources))
  return { outcome: 'pass', spans: [], note: `sources.json written with ${String(got.sources.length)} source(s)`, reply: got.reply }
}

const saved = (root: string, plan: PlanRow): Ran[] => JSON.parse(maybe(root, plan.id, 'runs.json') ?? '[]') as Ran[]

function against(root: string, plan: PlanRow, answer: string, sources: Source[], runs: Ran[], stated?: (answer: string) => void): Promise<Outcome> {
  return verified(askOf(root, plan), answer, sources, runs, () => headSha(rig(askOf(root, plan), plan) ?? srcDir(root, plan.id)), stated)
}

export function check(db: Db, root: string, plan: PlanRow): Promise<Outcome> {
  const again = refusalRows(db, plan.id)[0]?.span === 'research.quote_missing'
  return against(root, plan, get(root, plan.id, 'answer.md'), JSON.parse(get(root, plan.id, 'sources.json')) as Source[], saved(root, plan),
    again ? (text) => put(root, plan.id, 'answer.md', text) : undefined)
}


export function drafted(db: Db, root: string, plan: PlanRow, reply: string, read: Read = gh): Promise<Outcome> {
  const got = vetted(db, plan, reply, read)
  const live = outputs(pending(planDir(root, plan.id), `step-${String(steps.findIndex((s) => s.name === 'gather'))}`))
  return 'outcome' in got ? Promise.resolve(got) : against(root, plan, got.reply.replace(FENCE, '').trim(), got.sources, [...saved(root, plan), ...live, ...jobRun(db, root, plan)])
}

const row = (name: string, step: number): Step =>
  ({ step, name, seat: DEFAULT_BUILDER, fires: 'kernel', runs: name, gate: false, writes_verdict: false, verdict_gate: null })

export const steps: Step[] = ['question', 'gather', 'check', 'review', 'record'].map((name, i) =>
  name === 'gather' ? { ...row(name, i), seat: 'researcher', fires: 'seat', runs: 'researcher' }
  : name === 'review' ? { ...row(name, i), fires: 'seat', runs: 'senior_review' } : row(name, i))

const WRITTEN = 'question.json written'

const askOf = (root: string, plan: PlanRow): string =>
  ['ask.md', 'issue.md'].flatMap((name) => maybe(root, plan.id, name) ?? []).join('\n')

export function question(root: string, plan: PlanRow): Outcome {
  const ask = askOf(root, plan)
  const missing = unasked(ask)
  if (missing.length > 0) return { outcome: 'refuse', spans: ['ask.md'], note: `ask.md has no ${missing.join(' or ')} line` }
  put(root, plan.id, 'question.json', JSON.stringify(Object.fromEntries(said(ask).map(([key, , rest]) => [key, rest]))))
  const filled = said(ask).flatMap(([, label, , from]) => from === null ? [] : [`${label} from ${from}`])
  return { outcome: 'pass', spans: [], note: `${WRITTEN}${filled.length === 0 ? '' : `, filled: ${filled.join(', ')}`}` }
}

const OUTPUT = '**Output:**'

const SUITE = '**Suite:**'

function suited(db: Db, root: string, plan: PlanRow): Outcome | null {
  const named = askOf(root, plan).split('\n').find((l) => l.startsWith(SUITE))?.slice(SUITE.length).trim()
  if (named === undefined) return null
  try {
    planted(root, Number(named), join(srcDir(root, plan.id), '.cf/measure/suite'), scoredSuite(db, root, Number(named)))
    return null
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    logged(db, { plan: plan.id, kind: 'research.unsuited', actor: 'research', outcome: 'refuse', message: `${SUITE} ${named}: ${why}`, pointer: null, run: null })
    return { outcome: 'refuse', spans: ['ask.md'], note: why }
  }
}

/** The ask's `**Output:**` folder made absolute, or why it is refused. */
function output(ask: string, id: number): { out?: string } | { why: string } {
  const named = labelled(ask, OUTPUT)
  if (named === undefined) return {}
  const out = folderOf(named, id)
  return out === null ? { why: `${OUTPUT} ${named} is not a folder under ~/cf_work/` } : { out }
}

const before = (draft: string): string => `\n\n# Before you hand in\n\nWrite the answer and its closing fence to \`${draft}\`, run \`cf research check ${draft}\`, fix what it names, `
  + 'and hand in that draft only once it prints `pass`.'

const ceiling = (left: { spent: number; ceiling: number } | null): string => left === null ? '' : `\n\n# Ceiling\n\n${String(left.ceiling - left.spent)}`

export async function gather(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider, read: Read = gh, run: Npm = npm): Promise<Outcome> {
  const asked = question(root, plan)
  if (asked.outcome === 'refuse') return asked
  const suite = suited(db, root, plan)
  if (suite !== null) return suite
  const got = await gathering(db, root, plan, step, provider, read, run)
  return asked.note === WRITTEN ? got : { ...got, note: `${asked.note}; ${got.note}` }
}

async function gathering(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider, read: Read, run: Npm, measured = false, fetch = false): Promise<Outcome> {
  const ask = askOf(root, plan)
  const folder = output(ask, plan.id)
  if ('why' in folder) return { outcome: 'refuse', spans: ['ask.md'], note: folder.why }
  const { out } = folder
  const job = exited(db, root, plan)
  const measure = measured || ownMeasure(ask)
  const runs = fetch || (!measure && out !== undefined) ? 'fetcher' : measure || job !== null ? 'measurer' : null
  const uncut = runs === 'measurer' && rig(ask, plan) !== null && job === null ? rigged(root, plan.id) : null
  const clone = runs === 'measurer' ? rig(ask, plan) : null
  const refused: Outcome | null = clone !== null && uncut !== null ? { outcome: 'refuse', spans: ['measure.clone'], note: `fuzz-rig clone at ${clone}: ${uncut}` } : runs === 'measurer' ? installed(clone ?? srcDir(root, plan.id), run) : null
  if (refused !== null) return refused
  const seat = runs === null ? step : { ...step, seat: runs, runs }
  if (out !== undefined) mkdirSync(out, { recursive: true })
  const last = maybe(root, plan.id, 'answer.md')
  const kept = runs === 'measurer' && clone === null ? copied(db, root, plan, ask) : { input: '', saved: [], measured: false }
  const input = `# Ask\n\n${askOf(root, plan)}\n\n# question.json\n\n${get(root, plan.id, 'question.json')}${
    maybe(root, plan.id, 'refusal.md')?.replace(/^/, '\n\n# Refused — fix what this names\n\n') ?? ''}${last === null ? '' : `${ruling(root, plan)}\n\n# Your last answer — repair what the ask and the refusal name, keep the rest\n\n${
    last}\n\n# Its sources, [source:n] counting from 1\n\n${get(root, plan.id, 'sources.json')}`}${runs === null ? '' : `\n\n# HEAD\n\n${headSha(clone ?? srcDir(root, plan.id))}`}${
    out === undefined ? '' : `\n\n# Output\n\n${out}`}${job ?? ''}${runs === 'measurer' ? ceiling(budget(db, plan.id)) : ''}${
    kept.input}${runs === null ? before('.cf/draft.md') : runs === 'measurer' && clone === null ? before('.cf/measure/draft.md') : ''}`
  const fires: Provider = runs === null ? { ...provider, fire: (packet) => provider.fire({ ...packet, idle: Number.POSITIVE_INFINITY }) } : runs === 'measurer' && clone === null ? scratched(root, plan, provider, kept.measured, ask) : provider
  const draft = join(srcDir(root, plan.id), '.cf/draft.md')
  rmSync(draft, { force: true })
  const prior = runs === 'measurer' && clone === null ? transcripts(db, plan.id, step.step).length : 0
  const fired = await ran(db, root, plan, seat, fires, input, false, true, out, clone ?? undefined)
  if (fired.ended !== 'completed') return { outcome: 'refuse', spans: [fired.stop_reason ?? 'seat.exit'], note: `${seat.runs} ${fired.ended}` }
  if (runs !== null && RUN.test(fired.text)) return launched(db, root, plan, fired.text, runs === 'measurer' ? out ?? (clone === null ? undefined : jobOut(plan.id)) : undefined, clone ?? undefined)
  const [, needs, why = ''] = NEEDS.exec(fired.text) ?? []
  if (runs !== null && needs === 'needs_build' && why.trim() === '') return { outcome: 'refuse', spans: [`${seat.runs}.reason`], note: `${seat.runs}: needs_build has no reason: line` }
  if ((runs === null && needs === 'needs_run') || (runs === 'measurer' && out !== undefined && needs === 'needs_build')) return gathering(db, root, plan, step, provider, read, run, true, runs !== null)
  if (runs !== null && needs === 'needs_build') return unbuilt(db, root, plan, ask, runs, why.trim())
  const fromDraft = !FENCE.test(fired.text) && existsSync(draft)
  const reply = fromDraft ? readFileSync(draft, 'utf8') : fired.text
  const sources = sourced(db, root, plan, reply, read)
  if (sources.outcome === 'refuse') return sources
  if (runs !== null) put(root, plan.id, 'runs.json', JSON.stringify([...kept.saved, ...transcripts(db, plan.id, step.step).slice(prior).flatMap(outputs), ...jobRun(db, root, plan)]))
  put(root, plan.id, 'answer.md', (sources.reply ?? reply).replace(FENCE, '').trim())
  return { outcome: 'pass', spans: [], note: `${seat.runs}: answer.md written${fromDraft ? ' from .cf/draft.md, the reply had no fence' : ''}, ${sources.note}` }
}

export async function answered(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider): Promise<Outcome> {
  loadReviews(db, root)
  const answer = get(root, plan.id, 'answer.md')
  const folder = output(askOf(root, plan), plan.id)
  if ('why' in folder) return { outcome: 'refuse', spans: ['ask.md'], note: folder.why }
  const { out } = folder
  const input = { repo: srcDir(root, plan.id), issue: get(root, plan.id, 'question.json'),
    diff: `# answer.md\n\n${answer}\n\n# sources.json\n\n${get(root, plan.id, 'sources.json')}${out === undefined ? '' : `\n\n# Output\n\n${out}`}`,
    verdict: 'none: a research plan has no first reader' }
  const lead = `${spec(root, step.runs)}\n${readFileSync(join(root, 'seats/modes/research.md'), 'utf8')}`
  const built = benchPacket(root, step.runs, input, pending(planDir(root, plan.id), `step-${String(step.step)}`), lead)
  if ('refusal' in built) return { outcome: 'refuse', spans: [built.refusal.path], note: `${step.runs} packet refused on ${built.refusal.path}` }
  const fired = await provider.fire({ ...built.packet, ...granted(root, plan.id, out, built.packet.tools), steps: CAP_MAX, wall: wall(db) })
  const run = runLogged(db, { plan: plan.id, step: step.step, seat: step.runs, rule_hash: specHash(root, step.runs), provider: provider.name,
    model: built.packet.model, effort: built.packet.effort, exit: fired.exit, fired })
  byRun(db, run, fired.transcript_path)
  observed(db, fired.limits)
  if (fired.ended !== 'completed') return { outcome: 'refuse', spans: [fired.stop_reason ?? 'seat.exit'], note: `${step.runs} ${fired.ended}` }
  const judged = read(fired.text, answer)
  if (judged === null) return { outcome: 'refuse', spans: ['senior_review.fence'], note: `${step.runs} reply has no valid verdict fence` }
  if (judged.outcome === 'refuse') return { outcome: 'refuse', spans: judged.spans, note: judged.message, to: 1 }
  if (judged.outcome === 'needs_ceo') return { outcome: 'needs_ceo', spans: [], note: judged.message }
  put(root, plan.id, 'review.md', judged.message)
  return { outcome: 'pass', spans: [], note: `${step.runs}: review.md written` }
}

const [WRONG, UNKNOWN] = ['## Would be wrong if', '## Still unknown']

export function record(db: Db, root: string, plan: PlanRow, wire: Wire = WIRE): Outcome {
  const lines = get(root, plan.id, 'answer.md').split('\n')
  const wrong = lines.indexOf(WRONG)
  const unknown = lines.indexOf(UNKNOWN, wrong)
  if (wrong === -1 || unknown === -1) return { outcome: 'refuse', spans: ['answer.md'], note: `answer.md has no ${wrong === -1 ? WRONG : UNKNOWN} section` }
  const value = setting(db, 'science.dir')
  const dir = value.startsWith('~/') ? join(homedir(), value.slice(2)) : value
  if (dir === '' || !existsSync(dir)) return { outcome: 'refuse', spans: ['science.dir'], note: dir === '' ? 'science.dir is unset' : `science.dir ${dir} does not exist` }
  const title = titleOf(root, plan.id)
  if (title === null) return { outcome: 'refuse', spans: ['ask.md'], note: 'ask.md has no # title' }
  const day = new Date().toISOString().slice(0, 10)
  const path = join(dir, 'findings', `${day}_${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}.md`)
  const asked = JSON.parse(get(root, plan.id, 'question.json')) as { question: string; wrong_if: string }
  const sources = JSON.parse(get(root, plan.id, 'sources.json')) as Source[]
  const part = (from: number, to?: number): string => lines.slice(from, to).join('\n').trim()
  const answer = part(0, wrong)
  if (posts(db).some((p) => p.id === plan.id)) return { outcome: 'pass', spans: [], note: 'already recorded' }
  mkdirSync(join(dir, 'findings'), { recursive: true })
  writeFileSync(path, `${[`# ${title}`, '## Question', asked.question, '## Answer', answer, WRONG, asked.wrong_if, part(wrong + 1, unknown), '## Sources',
    sources.map((s, i) => `${String(i + 1)}. ${'run' in s ? named(s) :`${s.url} (${s.fetched_at})`}: "${plain(s).quote}"`).join('\n'), UNKNOWN,
    part(unknown + 1)].join('\n\n')}\n`)
  proofed(db, { id: plan.id, kind: 'note', dest: 'site', title, dek: asked.question, body: answer.split(/\s+/).slice(0, 150).join(' '),
    sources: JSON.stringify(sources.map((s) => ({ claim: plain(s).claim, ref: named(s) }))), checks: '[]', work_date: day, written_date: day })
  const ref = originRef(plan)
  if (ref !== null) wire.close(ref.repo, ref.no, '', `Finding: ${path}`)
  return { outcome: 'pass', spans: [], note: `finding at ${path}` }
}
