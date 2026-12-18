import { readFileSync, statSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { type At, type Extracted, lineCount } from './extract.ts'
import { LAYERS, RANGE } from './map.ts'

export interface Refused { rule: string; note: string }

interface Parsed { fields: Map<string, string>; sections: Map<string, string[]> }

interface Cited { section: string; name: string; cells: Map<string, string>; at: At | string | undefined }

export const FIELD = /^(\w+):\s*(.*)$/
const PLACEHOLDER = /<\w[^<>]*>/
const NONE = 'none'
const CONTEXT = 'context'

export function parsed(text: string): Parsed {
  const lines = (part: string): string[] => part.split('\n').map((l) => l.trimEnd())
  const [, ...sections] = text.split(/^## /m)
  return {
    fields: new Map(lines(text).map((l) => FIELD.exec(l)).filter((m) => m !== null).map((m) => [m[1] ?? '', m[2] ?? ''])),
    sections: new Map(sections.map(lines).map(([name = '', ...rest]) => [name, rest.filter((l) => l.startsWith('- ')).map((l) => l.slice(2))])),
  }
}

export const filled = (value: string | undefined): boolean => value !== undefined && value !== '' && !PLACEHOLDER.test(value)

function unfilled(given: Parsed, section: string, keys: string[]): string[] {
  return (given.sections.get(section) ?? []).filter((r) => r !== NONE).map((r) => r.split(' | '))
    .filter(([, ...pairs]) => !pairs.some((pair) => { const m = FIELD.exec(pair); return keys.includes(m?.[1] ?? '') && filled(m?.[2]) }))
    .map(([name = '']) => name)
}

const refuse = (rule: string, notes: string[]): Refused[] => notes.map((note) => ({ rule, note }))

function span(root: string, cited: string, facts: Extracted): At | string {
  const [, file = '', start = '', end = ''] = RANGE.exec(cited) ?? []
  if (file === '') return 'not <file> L<start>-L<end>'
  const path = resolve(root, file)
  const inside = path.startsWith(`${resolve(root)}${sep}`) && statSync(path, { throwIfNoEntry: false })?.isFile() === true
  const last = facts.sources[file] ?? (inside ? lineCount(readFileSync(path)) : undefined)
  if (last === undefined) return `a file not under ${root}`
  const [s, e] = [Number(start), Number(end)]
  return s < 1 || s > e || e > last ? `not a range inside its ${String(last)} lines` : { file, start: s, end: e }
}

function cites(root: string, given: Parsed, facts: Extracted): Cited[] {
  return [...given.sections].flatMap(([section, rows]) => rows.filter((r) => r !== NONE).map((r) => r.split(' | ')).flatMap(([name = '', ...pairs]) => {
    const cells = new Map(pairs.map((pair) => FIELD.exec(pair)).filter((m) => m !== null).map((m) => [m[1] ?? '', m[2] ?? '']))
    const at = cells.get('at')
    return [{ section, name, cells, at: at === undefined ? undefined : span(root, at, facts) }]
  }))
}

const BARE = /^(?:[A-Z]+\d+[a-z]? )?(\w+(?:\.\w+)?)/

const HOLDS: Record<string, (facts: Extracted, symbol: string, name: string) => [At[], string]> = {
  Guards: (facts) => [facts.checks, 'no require, revert or custom error'],
  Limits: (facts) => [[...facts.state, ...facts.checks], 'no state declaration or check'],
  Aggregates: (facts, symbol, name) => {
    const state = facts.state.find((v) => v.name === symbol || v.name.endsWith(`.${symbol}`))
    return [state === undefined ? [] : [state, ...state.writes], `no declaration of or write to ${name}`]
  },
}

function uncited(facts: Extracted, { section, name, at }: Cited): string[] {
  const holds = HOLDS[section]
  if (typeof at !== 'object' || holds === undefined || !at.file.startsWith('src/')) return []
  const [held, none] = holds(facts, BARE.exec(name)?.[1] ?? '', name)
  return held.some((f) => f.file === at.file && f.start >= at.start && f.start <= at.end) ? []
    : [`${CONTEXT}: ${name} under ## ${section} cites ${at.file} L${String(at.start)}-L${String(at.end)}, which hold ${none}`]
}

function moved(facts: Extracted, { section, name, cells }: Cited): string[] {
  const writers = facts.state.find((v) => v.name === name)?.writers
  if (section !== 'Aggregates' || writers === undefined) return []
  const named = (cells.get('movers') ?? '').split(',').map((m) => m.trim()).filter((m) => m !== '')
  const [missing, extra] = [writers.filter((w) => !named.includes(w)), named.filter((m) => !writers.includes(m))]
  return missing.length + extra.length === 0 ? []
    : [`${CONTEXT}: ${name} under ## Aggregates is missing movers ${missing.join(', ') || NONE} and has extra movers ${extra.join(', ') || NONE}`]
}

function untracked(given: Parsed, facts: Extracted): string[] {
  const named = (section: string): string[] => (given.sections.get(section) ?? []).map((r) => r.split(' | ')[0] ?? '')
  const reasoned = named('Not tracked').filter((name) => !unfilled(given, 'Not tracked', ['reason']).includes(name))
  const missing = (section: string, names: string[], what: string): string[] => names.filter((name) => ![...named(section), ...reasoned].includes(name))
    .map((name) => `${CONTEXT}: ${name} is ${what} in neither ## ${section} nor ## Not tracked with a reason`)
  return [...missing('Conversion points', facts.conversions.map((c) => c.name), 'a conversion point'), ...missing('Aggregates', facts.aggregates, 'an aggregate candidate')]
}

export function ranged(root: string, text: string, facts: Extracted): Refused[] {
  const given = parsed(text)
  const cited = cites(root, given, facts)
  return [
    ...refuse('handoff.field', LAYERS.filter(([layer]) => layer === CONTEXT).flatMap(([, names]) => names)
      .filter((name) => !given.sections.get(name)?.length).map((name) => `${CONTEXT}: ## ${name} is missing from map.md or has no row`)),
    ...refuse('handoff.range', cited.flatMap(({ section, name, cells, at }) => typeof at === 'string'
      ? [`${CONTEXT}: ${name} under ## ${section} cites ${cells.get('at') ?? ''}, ${at}`] : [])),
    ...refuse('handoff.cited', cited.flatMap((c) => uncited(facts, c))),
    ...refuse('handoff.movers', cited.flatMap((c) => moved(facts, c))),
    ...refuse('handoff.untracked', untracked(given, facts)),
  ]
}

export function layered(phase: string, before: string, after: string): Refused[] {
  const [was, now] = [parsed(before).sections, parsed(after).sections]
  return refuse('handoff.layer', LAYERS.filter(([layer]) => layer !== phase).flatMap(([layer, names]) => names
    .filter((name) => (was.get(name) ?? []).join('\n') !== (now.get(name) ?? []).join('\n'))
    .map((name) => `${phase}: ## ${name} is the ${layer} layer's and changed`)))
}
