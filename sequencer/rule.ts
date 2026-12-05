import { statSync } from 'node:fs'
import { join } from 'node:path'
import { logged } from '../store/events.ts'
import { edit, filesOf } from '../store/files.ts'
import type { Db } from '../store/index.ts'
import { builderRan, type PlanRow } from '../store/plans.ts'
import { cited, fresh, newest } from './cited.ts'
import { GITLINK } from './gitlinked.ts'
import { unruled } from './unruled.ts'
import { get, maybe, planDir, put, srcDir, tried } from './workspace.ts'

const OUTSIDE = /^ {2}- (\S+):1 authority\.outside_files$/gm

const RULED = /^## (?:Ruling|Answer from the director)/

export function opened(db: Db, root: string, plan: number): string[] {
  const from = new Map<string, string>()
  const named = new Map<string, string>()
  const linked = new Map<string, string>()
  for (const [name, text] of [['rulings.md', maybe(root, plan, 'rulings.md') ?? ''], ['issue.md', ruled(maybe(root, plan, 'issue.md') ?? '')]] as const) {
    for (const t of cited(text)) if (!from.has(t)) from.set(t, name)
    for (const t of fresh(srcDir(root, plan), text)) if (!named.has(t)) named.set(t, name)
    for (const m of newest(text).matchAll(GITLINK)) {
      const t = (m[1] ?? '').replace(/\.+$/, '')
      if (!linked.has(t)) linked.set(t, name)
      if (!linked.has('.gitmodules')) linked.set('.gitmodules', name)
    }
  }
  const tokens = [...from.keys()]
  const listed = new Set(filesOf(db, plan).map((f) => f.path))
  const file = (dir: string, t: string) => statSync(join(dir, t), { throwIfNoEntry: false })?.isFile() === true
  const here = tokens.filter((t) => !t.includes('..') && !t.startsWith('/') && file(srcDir(root, plan), t))
  for (const t of here.filter((h) => !listed.has(h))) edit(db, plan, 'add', t, 'ruling', `named in ${from.get(t) ?? ''}`, false)
  for (const [t, name] of linked) if (!listed.has(t) && !here.includes(t)) edit(db, plan, 'add', t, 'ruling', `named in ${name}`, !file(srcDir(root, plan), t))
  for (const [t, name] of named) if (!listed.has(t) && !linked.has(t)) edit(db, plan, 'add', t, 'ruling', `named in ${name}`, true)
  const missed = tokens.filter((t) => !here.includes(t) && !linked.has(t) && !named.has(t) && (t.includes('..') || t.includes('/') || !file(planDir(root, plan), t)))
  if (missed.length > 0) logged(db, { plan, kind: 'files', actor: 'ruling', outcome: 'refuse', message: `not in the checkout: ${missed.join(', ')}`, pointer: null, run: null })
  return missed
}

export function ruled(issue: string): string {
  return issue.split(/^(?=## )/m).findLast((s) => RULED.test(s)) ?? ''
}

export function stray(root: string, plan: PlanRow, text: string): string | null {
  const exists = (path: string) => statSync(join(root, path.replace(/(?::\d+(?:-\d+)?)?[.,;:]*$/, '')), { throwIfNoEntry: false }) !== undefined
  return [...text.matchAll(/\.cf\/work\/(\d+)\/[^\s`'"()]+/g)].find((m) => m[1] !== String(plan.id) && !exists(m[0]))?.[0] ?? null
}

export function rule(db: Db, root: string, plan: PlanRow, who: string, text: string): 'ask.md' | 'issue.md' | null {
  if (stray(root, plan, text) !== null) return null
  const section = `## Answer from the ${who} (${new Date().toISOString().slice(0, 10)})\n\n${text.trim()}\n`
  if (!builderRan(db, plan.id)) {
    put(root, plan.id, 'ask.md', `${maybe(root, plan.id, 'ask.md') ?? ''}\n${section}`)
    return 'ask.md'
  }
  put(root, plan.id, 'issue.md', above(maybe(root, plan.id, 'issue.md') ?? '', section))
  return 'issue.md'
}

/** A ruling on a Greptile stop at ready accepts the findings still open at the head. */
export function accepted(root: string, plan: PlanRow, answer: string): boolean {
  const text = maybe(root, plan.id, 'refusal.md') ?? ''
  if (!text.startsWith(`step ${String(plan.step)} ready `) || !/^ {2}- greptile:\d\/5$/m.test(text)) return false
  const sha = head(root, plan)
  if (sha === null) return false
  const { open } = unruled(root, plan.id, sha)
  if (open.length === 0) return false
  put(root, plan.id, 'rulings.md', `${maybe(root, plan.id, 'rulings.md') ?? ''}\naccepted:\n  head: ${sha.slice(0, 12)}\n  ids: ${
    open.join(', ')}\n  reason: ${answer.replace(/\s+/g, ' ').trim()}\n`)
  return true
}

/** A ruling on a red-CI stop at ready that overrules every red span excuses those runs at this head only. */
export function excusing(root: string, plan: PlanRow, answer: string): boolean {
  const text = maybe(root, plan.id, 'refusal.md') ?? ''
  const rows = (/^spans:\n((?: {2}.*(?:\n|$))*)/m.exec(text)?.[1] ?? '').split('\n').filter((l) => l.startsWith('  - ')).map((l) => l.slice(4))
  if (!text.startsWith(`step ${String(plan.step)} ready `) || rows.length === 0
    || !rows.every((r) => r.startsWith('ci.red ') && answer.includes(`${r} overruled`))) return false
  const sha = head(root, plan)
  if (sha === null) return false
  put(root, plan.id, 'rulings.md', `${maybe(root, plan.id, 'rulings.md') ?? ''}\noverruled:\n  head: ${sha.slice(0, 12)}\n  spans: ${
    rows.join(', ')}\n  reason: ${answer.replace(/\s+/g, ' ').trim()}\n`)
  return true
}

function head(root: string, plan: PlanRow): string | null {
  return tried(srcDir(root, plan.id), ['rev-parse', '--verify', '--quiet', 'HEAD'])?.trim() ?? null
}

/** Each path refused as outside the files that `answer` names gets a row under the brief's `## Outside the files`. */
export function owned(root: string, plan: PlanRow, answer: string): boolean {
  const why = answer.replace(/\s+/g, ' ').trim()
  const named = words(answer)
  const rows = [...railed(root, plan).matchAll(OUTSIDE)]
    .flatMap((m) => named.has(m[1] ?? '') ? [`- \`${m[1] ?? ''}\` — ${why}`] : [])
  if (rows.length === 0) return false
  const issue = get(root, plan.id, 'issue.md')
  const lines = issue.split('\n')
  const head = lines.findIndex((l) => l.trimEnd() === '## Outside the files')
  if (head === -1) {
    put(root, plan.id, 'issue.md', above(issue, `## Outside the files\n\n${rows.join('\n')}\n`))
    return true
  }
  const next = lines.findIndex((l, i) => i > head && l.startsWith('## '))
  let end = next === -1 ? lines.length : next
  while (end > head + 1 && lines[end - 1]?.trim() === '') end -= 1
  put(root, plan.id, 'issue.md', [...lines.slice(0, end), ...rows, ...lines.slice(end)].join('\n'))
  return true
}

export function edits(root: string, plan: PlanRow, answer: string): boolean {
  const outside = new Set([...railed(root, plan).matchAll(OUTSIDE)].map((m) => m[1] ?? ''))
  return /hand-?back/i.test(answer)
    || [...words(answer)].some((w) => (w.includes('/') || /\.[a-z]{2,5}$/i.test(w)) && !outside.has(w))
}

function words(answer: string): Set<string> {
  return new Set(answer.split(/[^\w./-]+/).map((w) => w.replace(/\.+$/, '')))
}

export function fenced(root: string, plan: PlanRow): boolean {
  return /^ {2}- \S+ authority\./m.test(railed(root, plan))
}

/** `refusal.md` outlives the stop that wrote it, so it counts only while the plan still stands on that step-3 refusal. */
function railed(root: string, plan: PlanRow): string {
  const text = maybe(root, plan.id, 'refusal.md') ?? ''
  return plan.step === 3 && text.startsWith('step 3 ') ? text : ''
}

function above(issue: string, section: string): string {
  const lines = issue.split('\n')
  const at = lines.indexOf('## Standing')
  return at === -1 ? `${issue}\n${section}` : [...lines.slice(0, at), section, ...lines.slice(at)].join('\n')
}
