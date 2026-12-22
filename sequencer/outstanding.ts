import { parse } from '../rails/diff.ts'
import type { Db } from '../store/index.ts'
import { asks } from '../store/signals.ts'
import { pointers, replies } from './handled.ts'
import { answered, listed } from './listed.ts'
import { diffOf, maybe } from './workspace.ts'

/** Each finding at `sha`, reviewer ask and inline comment in `ask.md`'s last `inline:` block: ruled with its reason, fixed by a pointer into the diff, or open. */
export function outstanding(db: Db, root: string, plan: number, sha: string): { open: string[]; ruled: { id: string; reason: string }[] } {
  const inline = [...(maybe(root, plan, 'ask.md') ?? '').matchAll(/^inline:\n((?:- r\d+ .*(?:\n|$))*)/gm)].at(-1)?.[1] ?? ''
  const ids = [...listed(root, plan, sha).map((f) => f.id), ...asks(db, plan).map((s) => `R${String(s.id)}`), ...[...inline.matchAll(/^- (r\d+) /gm)].map(([, id = '']) => id)]
  const [reply, pointer, said] = [replies(root, plan), pointers(root, plan, true), answered(root, plan)]
  const diffed = new Set(parse(diffOf(root, plan)).map((f) => f.path))
  const fixedAt = (line: string): string => line.startsWith('fixed: ') ? /([^\s`'"(),:]+):\d+/.exec(line)?.[1] ?? '' : ''
  const fixed = (id: string): boolean => [pointer(id).split(':')[0] ?? '', fixedAt(said.get(id) ?? '')].some((path) => diffed.has(path))
  return {
    open: ids.filter((id) => reply(id) === undefined && !fixed(id)),
    ruled: ids.flatMap((id) => { const reason = reply(id); return reason === undefined ? [] : [{ id, reason }] }),
  }
}
