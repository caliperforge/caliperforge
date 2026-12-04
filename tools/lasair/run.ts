import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { z } from 'zod'
import { hostValue } from '../../providers/credential.ts'

export const HOST = 'https://api.lasair.lsst.ac.uk/api/'
export const PAGE = 10000
/** The rubin-alert-monitor ingest shares this token and refuses 90 calls or more. */
const CAP = 90
const MEASURE = '.cf/measure'
const FIELDS = ['classification', 'version', 'explanation', 'classdict', 'url']

const Entry = z.object({ id: z.string(), type: z.unknown().optional() })
const Row = z.object({ diaObjectId: z.string(), classification: z.string().nullable(), classdict: z.unknown() })
type Row = z.infer<typeof Row>

export interface Options { topics: string[]; ids: string[]; since: string; budget: number; out: string }
interface Listed { at: string; ids: Set<string> }
interface Fetched { topic: string; rows: Row[]; error: string | null; unfetched: { offset: number; why: string } | null }
interface State { calls: number; halted: string | null }
type Post = (topic: string, offset: number) => Promise<{ status: number; rows: Row[] | null; error: string }>

export function options(args: string[]): Options {
  const { values: v } = parseArgs({ args, options: { topics: { type: 'string', multiple: true }, ids: { type: 'string', multiple: true },
    since: { type: 'string' }, budget: { type: 'string' }, out: { type: 'string' } } })
  const topics = (v.topics ?? []).flatMap((t) => t.split(','))
  const out = relative(resolve(MEASURE), resolve(v.out ?? MEASURE))
  const refusals: [boolean, string][] = [
    [!/^[1-9]\d*$/.test(v.budget ?? '') || Number(v.budget) >= CAP, `--budget must be an integer from 1 to ${String(CAP - 1)}`],
    [out === '' || out.startsWith('..') || isAbsolute(out), `--out must be a folder inside ${MEASURE}/`],
    [topics.length === 0 || !topics.every((t) => /^[a-z0-9_]+$/.test(t)), '--topics must name lowercase annotator topics'],
    [v.ids === undefined, '--ids must name at least one id list'],
    [!/^\d+(\.\d+)?$/.test(v.since ?? ''), '--since must be an MJD'],
  ]
  const refused = refusals.find(([bad]) => bad)
  if (refused !== undefined) throw new Error(refused[1])
  return { topics, ids: v.ids ?? [], since: v.since ?? '', budget: Number(v.budget), out: v.out ?? '' }
}

export async function annotated(o: Options, get: typeof fetch, token: string): Promise<{ md: string; calls: number }> {
  const sets = await Promise.all(o.ids.map(async (at): Promise<Listed> => ({ at, ids: listed(at, await bytes(at, get)) })))
  mkdirSync(o.out, { recursive: true })
  const log = join(o.out, 'calls.jsonl')
  writeFileSync(log, '')
  const state: State = { calls: 0, halted: null }
  const post: Post = async (topic, offset) => {
    state.calls += 1
    const res = await get(`${HOST}query/`, { method: 'POST', headers: { Authorization: `Token ${token}` }, body: form(topic, o.since, offset) })
    const text = await res.text()
    const rows = res.ok && text.startsWith('[') ? z.array(Row).parse(parse(text)) : null
    appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), topic, offset, status: res.status, rows: rows?.length ?? 0 })}\n`)
    if (res.status === 429) state.halted = `throttled: ${text}`
    return { status: res.status, rows, error: text }
  }
  const got: Fetched[] = []
  for (const topic of o.topics) got.push(await paged(topic, o.budget, state, post))
  const md = counts(sets, got)
  writeFileSync(join(o.out, 'counts.md'), md)
  return { md, calls: state.calls }
}

async function paged(topic: string, budget: number, state: State, post: Post): Promise<Fetched> {
  const rows: Row[] = []
  for (let offset = 0; ;) {
    if (state.halted === null && state.calls >= budget) state.halted = `budget of ${String(budget)} calls reached`
    if (state.halted !== null) return { topic, rows, error: null, unfetched: { offset, why: state.halted } }
    const page = await post(topic, offset)
    if (page.status === 429) continue
    if (page.rows === null) return { topic, rows, error: page.error, unfetched: null }
    rows.push(...page.rows)
    if (page.rows.length < PAGE) return { topic, rows, error: null, unfetched: null }
    offset += PAGE
  }
}

function form(topic: string, since: string, offset: number): URLSearchParams {
  return new URLSearchParams({
    tables: `objects,annotator:${topic}`,
    selected: ['objects.diaObjectId', ...FIELDS.map((f) => `${topic}.${f}`)].join(','),
    conditions: `objects.lastDiaSourceMjdTai > ${since} ORDER BY objects.diaObjectId`,
    limit: String(PAGE),
    offset: String(offset),
  })
}

/** diaObjectIds pass 2^53, so a numeric id keeps the digits it was sent with. */
function parse(text: string): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
    (key === 'id' || key === 'diaObjectId') && typeof value === 'number' ? context?.source : value)
}

async function bytes(at: string, get: typeof fetch): Promise<Buffer> {
  if (!at.startsWith('https://')) return readFileSync(at)
  const res = await get(at)
  if (!res.ok) throw new Error(`${at}: HTTP ${String(res.status)}`)
  return Buffer.from(await res.arrayBuffer())
}

function listed(at: string, raw: Buffer): Set<string> {
  const name = at.startsWith('https://') ? new URL(at).pathname : at
  const text = (name.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')
  const records = name.replace(/\.gz$/, '').endsWith('.jsonl') ? text.split('\n').filter((l) => l.trim() !== '').map(parse) : parse(text)
  return new Set(z.array(Entry).parse(records).filter((r) => r.type !== 'none').map((r) => r.id))
}

function counts(sets: Listed[], got: Fetched[]): string {
  const holders = got.map((t) => new Set(t.rows.map((r) => r.diaObjectId)))
  const others = (id: string) => holders.slice(1).some((h) => h.has(id))
  const count = (ids: Set<string>, has: (id: string) => boolean) => [...ids].filter(has).length
  const labels = sets.flatMap(({ at, ids }) => got.flatMap((t) => t.rows.filter((r) => ids.has(r.diaObjectId))
    .map((r) => [at, r.diaObjectId, t.topic, r.classification ?? ''].join('\t'))))
  return [
    '## Sets', table(['set', 'ids', ...got.map((t) => t.topic), `any but ${got[0]?.topic ?? ''}`],
      sets.map(({ at, ids }) => [at, ids.size, ...holders.map((h) => count(ids, (id) => h.has(id))), count(ids, others)])),
    '## Labels', table(['set', 'diaObjectId', 'topic', 'classification'], [...new Set(labels)].map((l) => l.split('\t'))),
    '## Topics', table(['topic', 'rows', 'classifications', 'classdict keys', 'error'],
      got.map((t) => [t.topic, t.rows.length, distinct(t.rows.map((r) => r.classification ?? '')), distinct(t.rows.flatMap(keys)), t.error ?? ''])),
    ...got.flatMap((t) => t.unfetched === null ? [] : [`Not fetched: \`${t.topic}\` from offset ${String(t.unfetched.offset)} (${t.unfetched.why})`]),
  ].join('\n\n') + '\n'
}

function keys(r: Row): string[] {
  const dict: unknown = typeof r.classdict === 'string' ? JSON.parse(r.classdict) : r.classdict
  return dict !== null && typeof dict === 'object' && !Array.isArray(dict) ? Object.keys(dict) : []
}

function distinct(values: string[]): string {
  return [...new Set(values)].sort().join(', ')
}

function table(head: string[], rows: (string | number)[][]): string {
  const line = (cells: (string | number)[]) => `| ${cells.map((c) => String(c).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')).join(' | ')} |`
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n')
}

if (import.meta.main) {
  process.setUncaughtExceptionCaptureCallback((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
  const o = options(process.argv.slice(2))
  const token = hostValue('LASAIR_LSST_TOKEN')
  if (token === null) throw new Error('LASAIR_LSST_TOKEN is not set')
  const { md, calls } = await annotated(o, fetch, token)
  process.stdout.write(`${md}\n${String(calls)} calls\n`)
}
