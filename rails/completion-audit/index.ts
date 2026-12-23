import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse, parseDocument } from 'yaml'
import { z } from 'zod'
import type { Db } from '../../store/index.ts'
import { addRail, type Verdict } from '../../store/verdict.ts'
import { parse as hunks } from '../diff.ts'

export type { Verdict }

const Manifest = z.object({
  rail: z.literal('completion-audit'),
  gate: z.literal('pre_review'),
  step: z.int().min(0).max(9),
  defect_class: z.string(),
})

const Row = z.object({
  id: z.string(),
  status: z.enum(['done', 'cannot-be-done', 'they-said-dont', 'brief-wrong', 'ci', 'disputed']),
  pointer: z.string().nullish(),
  why: z.string().nullish(),
})
const Envelope = z.object({ done: z.array(z.record(z.string(), z.unknown())).min(1) })

export function audit(handback: string, expected: string[], prev = '', diff = '', issue = '', rulings = ''): Verdict {
  const rows = carried(handback)
  const subject = createHash('sha256').update(handback).digest('hex')
  if (typeof rows === 'string') return refuse(subject, ['step-2.handback.md'], rows)
  const kept = (id: string): boolean => rows.get(id)?.status !== 'disputed' || (/^[GB]\d+$/.test(id) && (accepted(issue, id) || new RegExp(`\\b${id}\\b`).test(rulings)))
  const absent = expected.filter((id) => !kept(id) || !(rows.get(id)?.status === 'ci' ? /^\.github\/workflows\// : /\S/).test((rows.get(id)?.pointer ?? '').trim()))
  const stands = untouched(prev, diff)
  const forward = absent.filter(stands)
  const spans = absent.filter((id) => !stands(id))
  if (spans.length === 0) return { outcome: 'pass', defect_class: null, origin_kind: null, origin_ref: null, subject_digest: subject, spans, message: `${String(expected.length)} done-condition(s) carried with a pointer${also(forward)}` }
  return refuse(subject, spans, `${spans.join(', ')} expected by the ticket, absent from the handback or carried with no pointer`)
}

export function undone(handback: string, unmoved: boolean, issue = ''): Verdict {
  const subject = createHash('sha256').update(handback).digest('hex')
  const line = /^[-*>_ ]*Not done.*$/m.exec(handback)?.[0]
  if (line !== undefined) return refuse(subject, ['step-2.handback.md'], line.trim())
  const rows = carried(handback)
  const listed = typeof rows === 'string' ? [] : [...rows.values()]
  const wrong = listed.find((row) => row.status === 'brief-wrong')
  if (wrong !== undefined) return refuse(subject, [wrong.id], `brief-wrong: ${(wrong.why ?? '').trim()}`)
  const cannot = listed.filter((row) => /^D\d+$/.test(row.id) && row.status === 'cannot-be-done' && !accepted(issue, row.id)).map((row) => row.id)
  if (cannot.length > 0) return refuse(subject, cannot, `cannot-be-done: ${cannot.join(', ')}`)
  if (unmoved) return refuse(subject, ['rulings.md'], 'rulings.md changed since the last step-3 lap and the diff did not')
  return { outcome: 'pass', defect_class: null, origin_kind: null, origin_ref: null, subject_digest: subject, spans: [], message: 'no case handed back not done' }
}

function accepted(issue: string, id: string): boolean {
  return issue.split(/^(?=## )/m).some((section) => /^## (?:Ruling|Answer from the (?:director|measurer))/.test(section) && new RegExp(`\\b${id}\\b`).test(section))
}

function refuse(subject: string, spans: string[], message: string): Verdict {
  return {
    outcome: 'refuse', defect_class: null,
    origin_kind: 'rail',
    origin_ref: 'completion-audit',
    subject_digest: subject,
    spans,
    message,
  }
}

export function record(db: Db, plan: number, verdict: Verdict, seconds: number): number {
  const manifest = Manifest.parse(parse(readFileSync(join(import.meta.dirname, 'manifest.yaml'), 'utf8')))
  return addRail(db, manifest.gate, manifest.step, plan, manifest.rail, verdict, seconds)
}

/**
 * A rebuild reports on what it rebuilt, so a row the previous hand-back called done at a pointer the
 * rebuild's diff never touched still stands, and the fence leaving it out is not a case gone unanswered.
 */
function untouched(prev: string, diff: string): (id: string) => boolean {
  const touched = new Set(hunks(diff).map((file) => file.path))
  const rows = carried(prev)
  return (id) => {
    const row = typeof rows === 'string' ? undefined : rows.get(id)
    const path = (row?.pointer ?? '').split(':')[0] ?? ''
    return row?.status === 'done' && path !== '' && !touched.has(path)
  }
}

function also(forward: string[]): string {
  return forward.length === 0 ? '' : `, ${forward.join(', ')} carried forward from the previous handback`
}

export function carried(handback: string): Map<string, z.infer<typeof Row>> | string {
  const body = fenceOf(handback)
  if (body === null) return new Map()
  const whole = yaml(body)
  const envelope = Envelope.safeParse(whole)
  const rows = envelope.success ? envelope : Envelope.safeParse(yaml(doneOnly(body)))
  if (!rows.success) {
    if (whole instanceof Error) return `the handback fence is not YAML: ${whole.message}`
    return misshapen(whole) ? 'the done: rows are not in the standard shape (a list of id / status / pointer rows)' : new Map()
  }
  const done = rows.data.done.flatMap((row) => { const r = Row.safeParse(row); return r.success ? [r.data] : [] })
  const blank = done.find((row) => row.status === 'brief-wrong' && (row.why ?? '').trim() === '')
  return blank === undefined ? new Map(done.map((row) => [row.id, row])) : `${blank.id} is brief-wrong with no why: line`
}

function misshapen(whole: unknown): boolean {
  const done = typeof whole === 'object' && whole !== null && 'done' in whole ? whole.done : null
  if (done === undefined || done === null) return false
  return !Array.isArray(done) || done.some((item: unknown) => typeof item !== 'object' || item === null)
}

/** The seat prompts close the handback with the fence, so a `---` rule in the prose above it is not the fence. */
function fenceOf(handback: string): string | null {
  const lines = handback.split(/\r?\n/)
  const rules = lines.flatMap((line, i) => (/^---\s*$/.test(line) ? [i] : []))
  const [open, close] = rules.slice(-2)
  if (open === undefined || close === undefined) return null
  return lines.slice(open + 1, close).join('\n')
}

/** An unquoted `: ` in a `summary:` line breaks the whole fence, so the audit reads the `done:` rows on their own. */
function doneOnly(body: string): string {
  const at = /^done:/m.exec(body)
  if (at === null) return ''
  const rest = body.slice(at.index).split('\n')
  const end = rest.findIndex((line, i) => i > 0 && /^\S/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n')
}

function yaml(text: string): unknown {
  const doc = parseDocument(text)
  return doc.errors[0] ?? doc.toJS()
}
