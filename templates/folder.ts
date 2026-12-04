import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** `named` made absolute when it is a folder strictly under ~/cf_work/. */
export function work(named: string): string | null {
  const out = resolve(named.startsWith('~/') ? join(homedir(), named.slice(2)) : named)
  const rel = relative(join(homedir(), 'cf_work'), out)
  return rel === '' || rel.startsWith('..') || isAbsolute(rel) ? null : out
}

/** `named` through `work` when it is a path, else the plan's own ~/cf_work/<id>/ since words name no folder. */
export function folderOf(named: string, id: number): string | null {
  return work(/^[~/.]/.test(named) ? named : `~/cf_work/${String(id)}/`)
}
