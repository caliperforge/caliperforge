import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import ts from 'typescript'
import { fresh } from '../../checks/sqlite.ts'
import { walk } from '../../checks/tree.ts'
import { exported, lineAt } from '../../rails/tight/source.ts'
import { declaredNames } from '../../reviews/package.ts'
import { TEST } from '../../sequencer/brief.ts'
import { schema } from '../../store/index.ts'
import { settingKeys } from '../../store/lanes.ts'

export interface Row {
  kind: 'export' | 'file' | 'table' | 'column' | 'setting'
  at: string
  name: string
  looked: string
}

interface Edge { to: string; names: string[] | 'all' }

interface Source { path: string; text: string; words: Set<string>; src: ts.SourceFile; edges: Edge[] }

interface Scope { live: Source[]; rest: Source[] }

interface Line { at: string; text: string }

const ENTRIES = /^(cli\/cf|cli\/watch-main|checks\/run|tools\/[^/]+\/run)\.ts$/

export function unreached(root: string): Row[] {
  const paths = new Set(walk(root, (n) => n.endsWith('.ts')).map((p) => relative(root, p)))
  const all = [...paths].map((path) => parsed(root, path, paths))
  const code = new Map(all.filter((f) => !TEST.test(f.path)).map((f) => [f.path, f]))
  const reached = reachable(code)
  const scope = { live: all.filter((f) => reached.has(f.path)), rest: all.filter((f) => !reached.has(f.path)) }
  const files = [...code.values()].filter((f) => !reached.has(f.path))
    .flatMap((f) => row('file', `${f.path}:1`, f.path, verdict(`an import of ${f.path}`, scope, (g) => g.edges.some((e) => e.to === f.path))))
  return [...files, ...scope.live.flatMap((f) => exportRows(f, scope)), ...schemaRows(root, scope)]
}

function parsed(root: string, path: string, paths: Set<string>): Source {
  const text = readFileSync(join(root, path), 'utf8')
  const src = ts.createSourceFile('subject.ts', text, ts.ScriptTarget.ESNext, true)
  return { path, text, words: new Set(text.match(/\w+/g)), src, edges: src.statements.flatMap((s) => edgeOf(path, s, paths)) }
}

function edgeOf(path: string, s: ts.Statement, paths: Set<string>): Edge[] {
  if (!ts.isImportDeclaration(s) && !ts.isExportDeclaration(s)) return []
  const spec = s.moduleSpecifier
  if (spec === undefined || !ts.isStringLiteralLike(spec) || !spec.text.startsWith('.')) return []
  const to = join(dirname(path), spec.text)
  return [{ to: paths.has(to) ? to : `${to}.ts`, names: namesOf(s) }]
}

function namesOf(s: ts.ImportDeclaration | ts.ExportDeclaration): string[] | 'all' {
  const bound = ts.isImportDeclaration(s) ? s.importClause?.namedBindings : s.exportClause
  if (bound === undefined) return ts.isImportDeclaration(s) ? [] : 'all'
  if (ts.isNamespaceImport(bound) || ts.isNamespaceExport(bound)) return 'all'
  return bound.elements.map((e) => (e.propertyName ?? e.name).text)
}

function reachable(code: Map<string, Source>): Set<string> {
  const seen = new Set([...code.keys()].filter((p) => ENTRIES.test(p)))
  for (const path of seen) {
    for (const e of code.get(path)?.edges ?? []) if (code.has(e.to)) seen.add(e.to)
  }
  return seen
}

function exportRows(f: Source, scope: Scope): Row[] {
  const imports = (name: string) => (g: Source) => g.edges.some((e) => e.to === f.path && (e.names === 'all' || e.names.includes(name)))
  return exportsOf(f).filter(({ name }) => (f.text.match(new RegExp(`\\b${name}\\b`, 'g'))?.length ?? 0) < 2)
    .flatMap(({ name, line }) => row('export', `${f.path}:${String(line)}`, name, verdict(`import { ${name} } from ${f.path}`, scope, imports(name))))
}

function exportsOf(f: Source): { name: string; line: number }[] {
  return f.src.statements.flatMap((s) => {
    if (exported(s)) return declaredNames(s).map((name) => ({ name, line: lineAt(f.src, s.getStart(f.src)) }))
    if (!ts.isExportDeclaration(s) || s.moduleSpecifier !== undefined || s.exportClause === undefined || !ts.isNamedExports(s.exportClause)) return []
    return s.exportClause.elements.map((e) => ({ name: e.name.text, line: lineAt(f.src, e.getStart(f.src)) }))
  })
}

function schemaRows(root: string, scope: Scope): Row[] {
  const dir = join(root, 'schema')
  const db = fresh(dir)
  const lines: Line[] = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .flatMap((file) => readFileSync(join(dir, file), 'utf8').split('\n').map((text, i) => ({ at: `schema/${file}:${String(i + 1)}`, text })))
  const tables = schema(db).flatMap((sql) => /^CREATE TABLE "?(\w+)/.exec(sql)?.[1] ?? [])
  const word = (name: string) => (f: Source) => f.words.has(name)
  return [
    ...tables.flatMap((t) => row('table', lastAt(lines, new RegExp(`(CREATE TABLE|RENAME TO)\\s+"?${t}\\b`)), t, verdict(`\\b${t}\\b`, scope, word(t)))),
    ...tables.flatMap((t) => (db.pragma(`table_info(${t})`) as { name: string }[]).flatMap(({ name }) =>
      row('column', lastAt(lines, new RegExp(`^\\s*"?${name}\\b|ADD COLUMN\\s+"?${name}\\b`)), `${t}.${name}`, verdict(`\\b${name}\\b`, scope, word(name))))),
    ...settingKeys(db, '*').flatMap((key) => row('setting', lines.find((l) => l.text.includes(`'${key}'`))?.at ?? 'schema/', key,
      verdict(`'${key}'`, scope, (f) => prefixes(key).some((p) => f.text.includes(p))))),
  ]
}

function lastAt(lines: Line[], re: RegExp): string {
  return lines.findLast((l) => re.test(l.text))?.at ?? 'schema/'
}

function prefixes(key: string): string[] {
  const parts = key.split('.')
  return [key, ...[...parts.keys()].slice(2).map((n) => `${parts.slice(0, n).join('.')}.`)]
}

function verdict(what: string, scope: Scope, hit: (f: Source) => boolean): string | undefined {
  if (scope.live.some(hit)) return undefined
  const only = scope.rest.filter(hit).map((f) => f.path)
  return `${what} in ${String(scope.live.length)} reachable files; ${only.length === 0 ? 'nowhere' : `only in ${only.join(', ')}`}`
}

function row(kind: Row['kind'], at: string, name: string, looked: string | undefined): Row[] {
  return looked === undefined ? [] : [{ kind, at, name, looked }]
}
