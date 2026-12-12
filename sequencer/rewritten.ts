import { sections, without } from '../rails/diff.ts'
import { drop, maybe, put } from './workspace.ts'

/** `after`, the post-gate diff, less each file whose section the gates changed from `before` or added; `step-3.rewritten` lists them. */
export function rewrote(root: string, plan: number, before: string, after: string): string {
  const was = new Map(sections(before))
  const paths = sections(after).filter(([path, text]) => path !== '' && was.get(path) !== text).map(([path]) => path)
  if (paths.length > 0) put(root, plan, 'step-3.rewritten', paths.join('\n'))
  else drop(root, plan, 'step-3.rewritten')
  return without(after, paths)
}

/** `diff` less the files step 3's gates rewrote, which any later run of those gates rewrites again. */
export function unrewritten(root: string, plan: number, diff: string): string {
  return without(diff, (maybe(root, plan, 'step-3.rewritten') ?? '').split('\n'))
}
