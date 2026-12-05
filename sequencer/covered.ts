import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { cites as mentions } from '../cli/cites.ts'
import { WINDOW, type Read } from '../cli/gh.ts'
import { registered } from '../runner/rules.ts'
import { deliverablesOf } from '../store/deliverables.ts'
import { logged } from '../store/events.ts'
import { filed } from '../store/family.ts'
import type { Db } from '../store/index.ts'
import { held, newestOfOrigin, type PlanRow } from '../store/plans.ts'
import { refusalRows } from '../store/refusals.ts'
import { waitable } from '../store/stops.ts'
import { landed as fixed } from './landed.ts'

const Issues = z.array(z.object({ number: z.int(), title: z.string(), body: z.string(), url: z.string(),
  comments: z.array(z.object({ body: z.string() })).optional() }))

type Issue = z.infer<typeof Issues>[number]

/** The comment `land()` in sequencer/push.ts closes a landed ticket with. */
const LANDED = /landed on \S+ as ([0-9a-f]{7,40})/

const CODE = /`([^`]+)`|(\w+\(\))|\b(\w*(?:_|[a-z][A-Z])\w*)/g

const CITED = /([\w./-]+\.\w+):(\d+)(?:-(\d+))?/g

const PATH = /(?<![\w./:-])(?:[\w-]+\/)+[\w.-]+\.[a-z]{1,5}\b/g

const DAYS = 14

export type Cover = ({ verdict: 'landed'; no: number; url: string; sha: string | null; closed: string } | { verdict: 'open'; no: number; url: string; plan: number | null }
  | { verdict: 'unreplaced'; name: string } | { verdict: 'filed' }) & { open: number; landed: number; names: number }

interface Draft { title: string; text: string; spans: Cited[]; names: string[] }

interface Cited { path: string; from: number; to: number }

export function covered(db: Db, root: string, plan: PlanRow | null, repo: string, title: string, body: string, now: Date, read: Read,
  subject?: string): Cover {
  const since = new Date(now.getTime() - DAYS * 86_400_000).toISOString().slice(0, 10)
  const open = listed(read, repo, ['--state', 'open'], 'number,title,body,url')
  const landed = closed(read, repo, since)
    .flatMap((i) => {
      const sha = i.comments?.map((c) => LANDED.exec(c.body)?.[1]).find((s) => s !== undefined)
      return sha === undefined && i.stateReason !== 'COMPLETED' ? [] : [{ ...i, sha: sha ?? null }]
    })
  const names = registry(root)
  const counts = { open: open.length, landed: landed.length, names: names.length }
  const draft = { title, text: `${title}\n${body}`,
    spans: plan === null ? [] : cites(refusalRows(db, plan.id).map((r) => r.span ?? '').join('\n')), names: named(`${title}\n${body}`, names) }
  const hit = landed.find((i) => linked(draft, i, repo) || spanned(draft, i))
  if (hit !== undefined) return { verdict: 'landed', no: hit.number, url: hit.url, sha: hit.sha, closed: hit.closedAt, ...counts }
  for (const i of open.filter((o) => covers(draft, o, names))) {
    const on = newestOfOrigin(db, i.url)
    if (plan === null || (on !== undefined && waitable(db, on.id, plan.id))) {
      return { verdict: 'open', no: i.number, url: i.url, plan: on?.id ?? null, ...counts }
    }
  }
  const name = draft.names.find((n) => n !== subject)
  if (name !== undefined && !/^Replaces: \S/m.test(body)) return { verdict: 'unreplaced', name, ...counts }
  return { verdict: 'filed', ...counts }
}

export function compared(db: Db, plan: number | null, actor: string, title: string, cover: Cover, pointer: string | null): void {
  logged(db, { plan, kind: 'covered', actor, outcome: cover.verdict === 'unreplaced' ? 'refuse' : 'pass',
    message: `compared "${title}" with ${String(cover.open)} open, ${String(cover.landed)} landed, ${String(cover.names)} registry lines: ${said(cover)}`,
    pointer, run: null })
}

/** Holds the plan for the coo when two fixes filed on its family within a day for its stop's span landed and the stop came back. */
export function thrice(db: Db, plan: PlanRow, now: Date): { outcome: 'needs_coo'; message: string } | null {
  const fixes = filed(db, plan.id, now).flatMap((url) => {
    const id = newestOfOrigin(db, url)?.id
    if (id === undefined || !fixed(db, id)) return []
    const sha = /\/commit\/([0-9a-f]{7,40})$/.exec(deliverablesOf(db, id).find((d) => d.state === 'pushed')?.evidence ?? '')?.[1]
    return [`${url} as ${sha ?? 'no commit'}`]
  })
  if (fixes.length < 2) return null
  const why = `family repeat: ${fixes.join(' and ')} landed for ${refusalRows(db, plan.id)[0]?.span ?? ''}, and the stop came back after them`
  held(db, plan.id, 'coo', why)
  return { outcome: 'needs_coo', message: `file: held for the coo, ${why}` }
}

export function said(cover: Cover): string {
  switch (cover.verdict) {
    case 'landed': return cover.sha === null ? 'closed as completed with no commit' : `landed as ${cover.sha}`
    case 'open': return `covered by #${String(cover.no)}`
    case 'unreplaced': return `not filed: names registry line ${cover.name} with no Replaces: line`
    case 'filed': return 'filed'
  }
}

function listed(read: Read, repo: string, state: string[], fields: string): Issue[] {
  const found = Issues.parse(read(['issue', 'list', '--repo', repo, ...state, '--limit', String(WINDOW), '--json', fields]))
  if (found.length >= WINDOW) throw new Error(`gh issue list on ${repo} hit its cap of ${String(WINDOW)}; issues past it are unread`)
  return found
}

const PAGES = 10

const SEARCH = `query($q: String!, $after: String) { search(query: $q, type: ISSUE, first: ${String(WINDOW)}, after: $after) {
  pageInfo { hasNextPage endCursor } nodes { ... on Issue { number title body url closedAt stateReason comments(first: ${String(WINDOW)}) { nodes { body } } } } } }`

const Page = z.object({ data: z.object({ search: z.object({
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  nodes: z.array(z.object({ number: z.int(), title: z.string(), body: z.string(), url: z.string(), closedAt: z.string(),
    stateReason: z.string().nullable(), comments: z.object({ nodes: z.array(z.object({ body: z.string() })) }) })),
}) }) })

function closed(read: Read, repo: string, since: string, after: string | null = null, page = 1): (Issue & { closedAt: string; stateReason: string | null })[] {
  const { pageInfo, nodes } = Page.parse(read(['api', 'graphql', '-f', `query=${SEARCH}`,
    '-f', `q=repo:${repo} is:issue is:closed closed:>=${since} sort:created-desc`, ...(after === null ? [] : ['-f', `after=${after}`])])).data.search
  const found = nodes.map((n) => ({ ...n, comments: n.comments.nodes }))
  if (!pageInfo.hasNextPage) return found
  if (page === PAGES) throw new Error(`gh issue list on ${repo} hit its cap of ${String(WINDOW)}; issues past it are unread`)
  return [...found, ...closed(read, repo, since, pageInfo.endCursor, page + 1)]
}

function registry(root: string): string[] {
  return registered(root).flatMap((path) => [...readFileSync(join(root, path), 'utf8').matchAll(/^- name: (\S+)$/gm)].map((m) => m[1] ?? ''))
}

function covers(draft: Draft, issue: Issue, names: string[]): boolean {
  const text = `${issue.title}\n${issue.body}`
  const token = tokens(draft.title)[0]
  const paths = draft.text.match(PATH) ?? []
  return (token === undefined ? issue.title === draft.title : issue.title.includes(token))
    || spanned(draft, issue)
    || named(text, names).some((n) => draft.names.includes(n))
    || (paths.length > 0 && paths.every((p) => text.match(PATH)?.includes(p) === true))
}

function spanned(draft: Draft, issue: Issue): boolean {
  return cites(issue.body).some((c) => draft.spans.some((s) => s.path === c.path && c.from <= s.from && s.to <= c.to))
}

function linked(draft: Draft, issue: Issue, repo: string): boolean {
  return issue.title === draft.title || mentions(draft.text, repo, issue.number)
    || new RegExp(`(?<!\\w)#${String(issue.number)}(?!\\d)`).test(draft.text)
}

/** Backticked words, `name()` calls and identifiers with `_` or an inner capital, so prose that says "director" names no registry line. */
function tokens(text: string): string[] {
  return [...text.matchAll(CODE)].map((m) => m[1] ?? m[2] ?? m[3] ?? '')
}

function named(text: string, names: string[]): string[] {
  const said = new Set(tokens(text))
  return names.filter((n) => said.has(n))
}

function cites(text: string): Cited[] {
  return [...text.matchAll(CITED)].map((m) => ({ path: m[1] ?? '', from: Number(m[2]), to: Number(m[3] ?? m[2]) }))
}
