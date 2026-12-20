import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { work } from '../templates/folder.ts'

const ROW = /^- `([^`]+)` — (?:([^@\s]+)@(\S+) (\S+)(?: lines (\S+))?|(\S+))$/

type Row = { path: string } & ({ source: string } | { repo: string; sha: string; from: string; lines?: string | undefined })

export function rowOf(src: string, row: string, planned: string[]): Row[] {
  const [, path = '', repo = '', sha = '', from = '', lines, source = ''] = ROW.exec(row) ?? []
  if (from === '' && source === '') {
    throw new Error('not - `<checkout path>` — github.com/<owner>/<repo>@<sha> <path> [lines <from>-<to>] or ~/cf_work/<path>')
  }
  if (planned.some((p) => `${p}/`.startsWith(`${path}/`) || `${path}/`.startsWith(`${p}/`))) throw new Error(`${path} overlaps another row`)
  const at = source === '' ? null : work(source)
  const rows: Row[] = at === null || lstatSync(at, { throwIfNoEntry: false })?.isDirectory() !== true
    ? [source === '' ? { path, repo, sha, from, lines } : { path, source }]
    : readdirSync(at, { recursive: true, encoding: 'utf8' }).sort().filter((rel) => !lstatSync(join(at, rel)).isDirectory())
      .map((rel) => ({ path: `${path}/${rel}`, source: join(at, rel) }))
  if (rows.length === 0) throw new Error(`${String(at)} holds no file`)
  rows.forEach((r) => { placed(src, r.path) })
  return rows
}

function placed(src: string, path: string): void {
  const parts = path.split('/')
  if (parts.some((p) => ['', '.', '..'].includes(p) || p.toLowerCase() === '.git')) {
    throw new Error(`${path} is not a path in the checkout's working tree`)
  }
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join('/')
    const stat = lstatSync(join(src, at), { throwIfNoEntry: false })
    const last = i === parts.length
    if (last && stat?.isDirectory() === true) throw new Error(`${at} is a folder; list each file, not the folder`)
    if (stat !== undefined && !(last ? stat.isFile() : stat.isDirectory())) throw new Error(`${at} is not a regular ${last ? 'file' : 'folder'}`)
  }
}
