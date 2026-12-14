import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { z } from 'zod'
import { gh, type Read } from '../cli/gh.ts'
import type { Provider } from '../providers/kind.ts'
import { shell } from '../rails/ci-green/index.ts'
import type { Outcome } from '../sequencer/kind.ts'
import type { Ran } from '../sequencer/long-job.ts'
import { prose } from '../sequencer/prose.ts'
import { ran } from '../sequencer/seat.ts'
import { get, headSha, maybe, put, srcDir } from '../sequencer/workspace.ts'
import { ours, readyOn, targeted } from '../store/account.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { zone } from '../store/lanes.ts'
import type { PlanRow } from '../store/plans.ts'
import { refusalRows } from '../store/refusals.ts'
import { addTarget, newestAccount, type Target } from '../store/targets.ts'
import { DEFAULT_BUILDER, type Step } from './pr-path.ts'

const row = (name: string, step: number): Step =>
  ({ step, name, seat: DEFAULT_BUILDER, fires: 'kernel', runs: name, gate: false, writes_verdict: false, verdict_gate: null })

export const steps: Step[] = ['read', 'brief', 'check', 'ideas', 'log'].map((name, i) =>
  name === 'brief' ? { ...row(name, i), seat: 'account_lead', fires: 'seat', runs: 'account_lead' } : row(name, i))

const [REPOS, LOG] = ['## Repos and channels', '## Log']

const REPO = /^[\w.-]+\/[\w.-]+$/

const DATED = /^- \d{4}-\d{2}-\d{2} /

const Ideas = z.array(z.object({ repo: z.string().regex(REPO), issue: z.int().positive(), why: z.string(), size: z.string() }))

const IDEAS = /(?:^|\n)(?:```\w*\n)?---[ \t]*\n(ideas:[\s\S]*?)\n---[ \t]*(?:\n```[ \t]*)?/

const FENCE = /(?:^|\n)(?:```\w*\n)?---[ \t]*\n(sources:[\s\S]*?)\n---[ \t]*(?:\n```[ \t]*)?\s*$/

const MOVING = /^(https?:\/\/(?:github\.com\/[^/]+\/[^/]+\/(?:blob|commits)|raw\.githubusercontent\.com\/[^/]+\/[^/]+|api\.github\.com\/repos\/[^/]+\/[^/]+\/(?:commits|git\/trees))\/)(main|master|HEAD)(?=[/?#]|$)/

const REPOS_URL = /^https?:\/\/[^/]+\/(?:repos\/)?([^/]+\/[^/]+)/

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

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()

const RULER = /^(?=.*\|)(?=.*-)[ |:-]+$/

const ROW = /^\s*\|/

const LINK = /https?:\/\/[^\s|)\]>]+/g

const SKIPPED = /^(#{1,6})[ \t]+(?:Method|Not found|Still unknown|How I applied it):?[ \t]*$[\s\S]*?(?=^(?!\1#)#{1,6}[ \t]|(?![\s\S]))/gim

const bare = (s: string): string => flat(s.replace(/[*_`"“”>]/g, ''))

const cited = (claim: string, sources: Source[]): Source[] | null => {
  const links: string[] = ROW.test(claim) ? claim.match(LINK) ?? [] : []
  const all = [...[...claim.matchAll(/\[source:(\d+)\]/g)].map((m) => sources[Number(m[1]) - 1]), ...sources.filter((s) => 'url' in s && links.includes(s.url))]
  return all.length > 0 && all.every((s) => s !== undefined) ? all : null
}

type Page = { ok: true; text: string } | { ok: false; text: string; span: 'research.dead_source' | 'research.pdf_unread' }

const ENTITY: Record<string, string> = { '&amp;': '&', '&#39;': "'", '&quot;': '"', '&nbsp;': ' ' }

function pdf(bytes: ArrayBuffer): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'research-'))
  try {
    const file = join(dir, 'page.pdf')
    writeFileSync(file, Buffer.from(bytes))
    const got = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' })
    return got.status === 0 ? got.stdout : null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function seen(url: string, res: Response): Promise<string | null> {
  const type = res.headers.get('content-type') ?? ''
  const { pathname, hostname } = new URL(url)
  if (type.includes('application/pdf') || pathname.endsWith('.pdf')) return pdf(await res.arrayBuffer())
  const text = await res.text()
  if (type.includes('text/html')) {
    return text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<[^>]*>/g, ' ').replace(/&(?:amp|#39|quot|nbsp);/g, (e) => ENTITY[e] ?? e)
  }
  return pathname.endsWith('.md') || hostname === 'raw.githubusercontent.com' ? text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') : text
}

const JOB = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/\d+\/job\/(\d+)(?:[?#]\S*)?$/

const dead = (error: unknown): Page => ({ ok: false, text: error instanceof Error ? error.message : String(error), span: 'research.dead_source' })

const jobLog = (url: string): Promise<Page> => new Promise<string>((resolve) => { resolve(shell(['api', url.replace(JOB, 'repos/$1/$2/actions/jobs/$3/logs')])) })
  .then((text): Page => ({ ok: true, text: flat(text) }), dead)

const page = (url: string): Promise<Page> => JOB.test(url) ? jobLog(url) : fetch(url).then(
  async (res): Promise<Page> => {
    if (!res.ok) return { ok: false, text: String(res.status), span: 'research.dead_source' }
    const text = await seen(url, res)
    return text === null ? { ok: false, text: url, span: 'research.pdf_unread' } : { ok: true, text: flat(text) }
  },
  dead)

function unmeasured(given: Ran[], at: () => string, runs: { claim: string; command: string; commit: string; quote: string }[]): Outcome | null {
  if (runs.length === 0) return null
  const head = at()
  const stale = runs.filter((r) => r.commit !== head).map((r) => `"${r.claim}" (${r.command})`)
  if (stale.length > 0) return { outcome: 'refuse', spans: ['research.run_commit'], note: `run not at HEAD ${head} for ${stale.join(', ')}` }
  const missing = runs.filter((r) => !given.some((g) => g.command === r.command && flat(g.output).includes(flat(r.quote))))
    .map((r) => `"${r.claim}" (${r.command})`)
  return missing.length > 0 ? { outcome: 'refuse', spans: ['research.run_missing'], note: `quote not in the run's output for ${missing.join(', ')}` } : null
}

const MARK = /\s*\[source:\d+\]/

function plainly(answer: string, failing: { claim: string; url: string }[]): string {
  return [...new Set(failing.map((f) => f.claim))].reduce((text, claim) => {
    const urls = [...new Set(failing.filter((f) => f.claim === claim && !claim.includes(f.url)).map((f) => ` (${f.url})`))].join('')
    return text.split(claim).join(claim.replace(/["“”]/g, '').replace(MARK, (mark) => `${urls}${mark}`))
  }, answer)
}

const TOKENS = [/`([^`]*)`/g, /\d{4}-\d{2}-\d{2}/g, /\d+(?:[.,]\d+)*/g]

function unquoted(claims: { sentence: string }[], sources: Source[]): Outcome | null {
  const failing = claims.filter(({ sentence }) => MARK.test(sentence)).flatMap(({ sentence }) => {
    const quotes = [...sentence.matchAll(/\[source:(\d+)\]/g)].flatMap((m) => {
      const s = sources[Number(m[1]) - 1]
      return s === undefined ? [] : [flat('run' in s ? s.run.quote : s.quote)]
    })
    const tokens = TOKENS.reduce(({ rest, got }, re) => ({ rest: rest.replace(re, ' '), got: [...got, ...[...rest.matchAll(re)].map((m) => m[1] ?? m[0])] }),
      { rest: sentence.replace(/\[source:\d+\]/g, '').replace(LINK, ''), got: [] as string[] }).got
    return tokens.filter((t) => !quotes.some((q) => q.includes(t))).map((t) => `"${t}" in "${sentence}"`)
  })
  return failing.length > 0 ? { outcome: 'refuse', spans: ['research.claim_unquoted'], note: `not in the cited quote: ${failing.join(', ')}` } : null
}

async function verified(ask: string, answer: string, sources: Source[], runs: Ran[], head: () => string, stated?: (answer: string) => void): Promise<Outcome> {
  if (sources.length === 0) return { outcome: 'pass', spans: [], note: 'no sources: nothing found' }
  const asked = bare(ask)
  const lines = answer.replace(SKIPPED, '').split('\n')
  const claims = lines.filter((l, i) => l.trim() !== '' && !l.startsWith('#') && !RULER.test(l) && !RULER.test(lines[i + 1] ?? ''))
    .flatMap((l) => ROW.test(l) ? [l] : l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').split(/(?<=^(?:[^`"“]|`[^`]*`|"[^"]*"|“[^”]*”|"(?![^"]*")|“(?![^”]*”))*(?:[.!?]|\[source:\d+\]))\s+(?!\[source:)/))
    .filter((sentence) => !asked.includes(bare(sentence)) && !/:(?:\*\*)?\s*$/.test(sentence))
    .map((sentence) => ({ sentence, cited: cited(sentence, sources) }))
  const unsourced = claims.filter((c) => c.cited === null).map((c) => `"${c.sentence}"`)
  if (unsourced.length > 0) return { outcome: 'refuse', spans: ['research.unsourced'], note: `no source for ${unsourced.join(', ')}` }
  const measured = unmeasured(runs, head, claims.flatMap((c) => (c.cited ?? []).flatMap((s) => 'run' in s ? [{ ...s.run, claim: c.sentence }] : [])))
  if (measured !== null) return measured
  const cites = claims.flatMap((c) => (c.cited ?? []).flatMap((s) => 'url' in s ? [{ claim: c.sentence, url: s.url, quote: flat(s.quote) }] : []))
  const pages = new Map(await Promise.all([...new Set(cites.map((c) => c.url))].map(async (url) => [url, await page(url)] as const)))
  const unread = [...pages].filter(([, p]) => !p.ok && p.span === 'research.pdf_unread').map(([url]) => url)
  if (unread.length > 0) return { outcome: 'refuse', spans: ['research.pdf_unread'], note: `pdftotext could not read ${unread.join(', ')}` }
  const dead = [...pages].filter(([, p]) => !p.ok && p.span === 'research.dead_source').map(([url, p]) => `${url} (${p.text})`)
  if (dead.length > 0) return { outcome: 'refuse', spans: ['research.dead_source'], note: `dead source: ${dead.join(', ')}` }
  const failing = cites.filter((c) => pages.get(c.url)?.text.includes(c.quote) !== true)
  const missing = failing.map((c) => `"${c.claim}" (${c.url})`)
  if (missing.length > 0 && stated !== undefined) {
    stated(plainly(answer, failing))
    return { outcome: 'pass', spans: [], note: `quote not on the page again, stated plainly with its URL for ${missing.join(', ')}` }
  }
  if (missing.length > 0) return { outcome: 'refuse', spans: ['research.quote_missing'], note: `quote not on the page for ${missing.join(', ')}` }
  const past = unquoted(claims, sources)
  if (past !== null) return past
  return { outcome: 'pass', spans: [], note: `${String(claims.length)} sentence(s) checked against ${String(pages.size)} url(s)` }
}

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
    const [commit] = Commits.parse(read(['api', `repos/${REPOS_URL.exec(url)?.[1] ?? ''}/commits?sha=${ref}&until=${fetched_at}&per_page=1`]))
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

export function check(db: Db, root: string, plan: PlanRow): Promise<Outcome> {
  const ask = ['ask.md', 'issue.md'].flatMap((name) => maybe(root, plan.id, name) ?? []).join('\n')
  const again = refusalRows(db, plan.id)[0]?.span === 'research.quote_missing'
  return verified(ask, get(root, plan.id, 'answer.md'), JSON.parse(get(root, plan.id, 'sources.json')) as Source[], [],
    () => headSha(srcDir(root, plan.id)), again ? (text) => put(root, plan.id, 'answer.md', text) : undefined)
}

function account(root: string, plan: PlanRow): { path: string; text: string } | Outcome {
  const ask = maybe(root, plan.id, 'ask.md') ?? maybe(root, plan.id, 'issue.md') ?? ''
  const slug = /^\*\*Account:\*\*[ \t]*([\w-]+)[ \t]*$/m.exec(ask)?.[1]
  if (slug === undefined) return { outcome: 'refuse', spans: ['ask.md'], note: 'ask.md has no **Account:** line' }
  const path = join('accounts', `${slug}.md`)
  if (!existsSync(join(root, path))) return { outcome: 'refuse', spans: [path], note: `${path} is missing` }
  return { path, text: readFileSync(join(root, path), 'utf8') }
}

function section(lines: string[], heading: string): { from: number; body: string[] } | null {
  const at = lines.indexOf(heading)
  if (at === -1) return null
  const next = lines.findIndex((l, i) => i > at && l.startsWith('## '))
  return { from: at + 1, body: lines.slice(at + 1, next === -1 ? lines.length : next) }
}

function repos(text: string): string[] {
  return (section(text.split('\n'), REPOS)?.body ?? []).map((l) => l.replace(/^- /, '')).filter((l) => REPO.test(l))
}

export function reading(db: Db, root: string, plan: PlanRow): Outcome {
  const found = account(root, plan)
  if ('outcome' in found) return found
  const names = repos(found.text)
  const rows = names.map((repo) => ours(db, repo))
  const listed = (key: 'plans' | 'prs' | 'targets'): string => rows.flatMap((r) => r[key].map((x) => JSON.stringify(x))).join('\n') || 'none'
  put(root, plan.id, 'reading.md', `${found.text.trimEnd()}\n\n# Our plans\n\n${listed('plans')}\n\n# Our pull requests\n\n${listed('prs')}\n\n# Our targets\n\n${listed('targets')}\n`)
  return { outcome: 'pass', spans: [], note: `reading.md written from ${found.path} and ${String(names.length)} repo(s)` }
}

export async function brief(db: Db, root: string, plan: PlanRow, step: Step, provider: Provider): Promise<Outcome> {
  const input = `# Account\n\n${get(root, plan.id, 'reading.md')}${
    maybe(root, plan.id, 'refusal.md')?.replace(/^/, '\n\n# Refused — fix what this names\n\n') ?? ''}`
  const fired = await ran(db, root, plan, step, provider, input, false)
  if (fired.ended !== 'completed') return { outcome: 'refuse', spans: [fired.stop_reason ?? 'seat.exit'], note: `${step.runs} ${fired.ended}` }
  const sources = sourced(db, root, plan, fired.text)
  if (sources.outcome === 'refuse') return sources
  const got = Ideas.safeParse((prose(IDEAS.exec(fired.text)?.[1] ?? '', ['why', 'size']) as { ideas?: unknown } | null)?.ideas)
  if (!got.success) {
    return { outcome: 'refuse', spans: ['account_lead.ideas'],
      note: `${step.runs} reply has no valid ideas fence: ${got.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` }
  }
  const body = (sources.reply ?? fired.text).replace(IDEAS, '').replace(FENCE, '').trim()
  const draft = section(body.split('\n'), '## Draft')
  if (draft !== null && !draft.body.some((l) => /\[source:\d+\]/.test(l))) {
    return { outcome: 'refuse', spans: ['account_lead.draft'], note: '## Draft cites no source: a check-in with no result' }
  }
  put(root, plan.id, 'ideas.json', JSON.stringify(got.data))
  put(root, plan.id, 'answer.md', body)
  return { outcome: 'pass', spans: [], note: `${step.runs}: answer.md written, ${sources.note}` }
}

export function ideas(db: Db, root: string, plan: PlanRow): Outcome {
  const got = Ideas.safeParse(JSON.parse(get(root, plan.id, 'ideas.json')))
  if (!got.success) return { outcome: 'refuse', spans: ['ideas.json'], note: got.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') }
  const day = new Date().toISOString().slice(0, 10)
  const stored = got.data.filter((i) => targeted(db, i.repo, i.issue)).length
  const fresh = got.data.filter((i, n) => !targeted(db, i.repo, i.issue) && got.data.findIndex((j) => j.repo === i.repo && j.issue === i.issue) === n)
  const rows = fresh.flatMap((i): Target[] => {
    const known = newestAccount(db, i.repo) as { id: number } | undefined
    return known === undefined ? [] : [{ account_id: known.id, repo: i.repo, issue_no: i.issue, named_merger: '', state: 'ready',
      evidence_measured_at: day, evidence: `https://github.com/${i.repo}/issues/${String(i.issue)}` }]
  })
  const unknown = [...new Set(fresh.filter((i) => !rows.some((r) => r.repo === i.repo)).map((i) => i.repo))]
  if (unknown.length > 0) return { outcome: 'refuse', spans: ['accounts'], note: `no accounts row for ${unknown.join(', ')}` }
  db.transaction(() => { for (const r of rows) addTarget(db, r) })()
  return { outcome: 'pass', spans: [], note: `${String(rows.length)} target(s) written ready, ${String(stored)} already in targets, ${String(got.data.length - stored - rows.length)} repeated` }
}

export function log(db: Db, root: string, plan: PlanRow): Outcome {
  const found = account(root, plan)
  if ('outcome' in found) return found
  const dir = join('accounts', 'briefs', basename(found.path, '.md'))
  const written = join(dir, `${new Date(Date.now() + zone(db) * 60000).toISOString().slice(0, 10)}.md`)
  mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, written), `**Ready targets:** ${String(readyOn(db, repos(found.text)))}\n\n${get(root, plan.id, 'answer.md')}\n`)
  const lines = found.text.split('\n')
  const at = section(lines, LOG)
  if (at === null) return { outcome: 'refuse', spans: [found.path], note: `${found.path} has no ${LOG} section` }
  const rows = [...new Set(get(root, plan.id, 'answer.md').split('\n').filter((l) => DATED.test(l) && !at.body.includes(l)))]
  if (rows.length === 0) return { outcome: 'pass', spans: [], note: `${written} written; no new ${LOG} rows` }
  lines.splice(at.from + at.body.findLastIndex((l) => l.trim() !== '') + 1, 0, ...rows)
  writeFileSync(join(root, found.path), lines.join('\n'))
  return { outcome: 'pass', spans: [], note: `${written} written; ${String(rows.length)} row(s) added to ${found.path} ${LOG}` }
}
