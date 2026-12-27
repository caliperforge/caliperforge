import { createHash } from 'node:crypto'
import { parse, type FileDiff, type Line } from '../diff.ts'
import type { Verdict } from '../record.ts'
import { conventionsOf, QUOTED, TITLE } from './languages.ts'
import { carried, moved } from './moved.ts'

export { ASSERT } from './languages.ts'
export const TEST_FILE = /(?:^|\/)[Tt]ests?\/|\.(?:test|spec)\.[jt]sx?$|_test\.(?:go|rb|py)$|_spec\.(?:rb|lua)$|(?:^|\/)test_[^/]*\.py$|Test\.php$/
const STRICT = /\.(?:toBe|toEqual|toStrictEqual|toMatchObject|toMatchInlineSnapshot|toHaveBeenCalledWith|toThrowError|toContain)\s*\(/
const LOOSE = /\.(?:toBeDefined|toBeTruthy|toBeFalsy|toBeUndefined|toBeNull)\s*\(\s*\)|\bexpect\.(?:anything|any)\s*\(/
export const TEST = new RegExp(`\\b(?:test|it)${QUOTED}`)
const REMOVED = /^[ \t]*(?:[-*][ \t]+)?`?(- removed: (.+?) \| file: (\S+) \| why: (?:replaced by '.+'|retired by brief line '.+'))`?\s*$/gm
const RETIRE = "a test retired on purpose goes in the hand-back or removed-tests.md as `- removed: <exact test title> | file: <path> | why: replaced by '<new title>'` (or `why: retired by brief line '<quote>'`), one line per removed title in that file, and a skip is never spared"

export function retired(...texts: string[]): string {
  return texts.flatMap((t) => [...t.matchAll(REMOVED)].map((m) => m[1] ?? '')).join('\n')
}

export function titleOf(text: string, pattern: RegExp): string | undefined {
  return pattern.exec(text)?.at(-1)?.replace(/\\(.)/g, '$1')
}

export function weakened(diff: string, suite: 'green' | 'red', named = '', removed = ''): Verdict {
  const blocks = [...removed.matchAll(REMOVED)]
  const listed = (path: string): string[] => blocks.flatMap((m) => m[3] === path ? [m[2] ?? ''] : [])
  const files = parse(diff).filter((f) => TEST_FILE.test(f.path) || f.path.endsWith('.rs'))
  const pairs = carried(files)
  const spans = files.flatMap((f) => judge(f, named, listed(f.path), pairs))
  const unlisted = files.flatMap((f) => titles(f).filter((t) => !listed(f.path).includes(t)).map((t) => `'${t}'`))
  const subject_digest = createHash('sha256').update(`${diff}\n${suite}`).digest('hex')
  if (spans.length === 0 || suite === 'red') {
    return { outcome: 'pass', defect_class: null, origin_kind: null, origin_ref: null, subject_digest, spans, message: message(spans.length, suite) }
  }
  return {
    outcome: 'refuse', defect_class: null,
    origin_kind: 'rail',
    origin_ref: 'test-weakened',
    subject_digest,
    spans,
    message: `${String(spans.length)} assertion(s) removed, loosened or skipped while the suite went green; ${unlisted.length > 0 ? `not listed: ${unlisted.join(', ')}; ` : ''}${RETIRE}`,
  }
}

function titles(file: FileDiff): string[] {
  const { title } = conventionsOf(file.path)
  return file.removed.flatMap((l) => titleOf(l.text, title) ?? [])
}

function judge(file: FileDiff, named: string, listed: string[], pairs: Set<Line>): string[] {
  const { assert, skip } = conventionsOf(file.path)
  const isMoved = moved(file, skip)
  const skipped = file.added.filter((l) => skip.test(l.text) && !isMoved(l)).map((l) => span(l, 'test.weakened.skipped'))
  const removedTitles = titles(file)
  if (removedTitles.length > 0 && removedTitles.every((t) => listed.includes(t))) return skipped
  if (file.deleted) {
    const asserted = TEST_FILE.test(file.path) || file.removed.some((l) => assert.test(l.text))
    return asserted && !named.includes(file.path) ? [gone(file, assert)] : []
  }
  const spared = new Set([...exempt(file.removed, named, listed), ...pairs])
  const removed = file.removed.filter((l) => assert.test(l.text) && !spared.has(l))
  const added = file.added.filter((l) => assert.test(l.text) && !spared.has(l))
  const loose = file.added.filter((l) => LOOSE.test(l.text))
  const downgraded = count(file.removed.filter((l) => !spared.has(l)), STRICT) > count(file.added.filter((l) => !spared.has(l)), STRICT) && loose.length > 0
  return [
    ...(removed.length > added.length ? [span(removed[0], 'test.weakened.removed')] : []),
    ...(downgraded ? [span(loose[0], 'test.weakened.loosened')] : []),
    ...skipped,
  ]
}

/** `parse` does not advance the cursor on `-` lines, so one run of removed lines shares one `line`. */
function exempt(removed: Line[], named: string, listed: string[]): Set<Line> {
  const spared = new Set<Line>()
  let title: string | undefined
  removed.forEach((l, i) => {
    if (removed[i - 1]?.line !== l.line) title = undefined
    title = titleOf(l.text, TITLE) ?? title
    if ((title !== undefined && named.includes(title)) || listed.includes(l.text.trim())) spared.add(l)
  })
  return spared
}

function gone(file: FileDiff, assert: RegExp): string {
  const first = file.removed.find((l) => assert.test(l.text))
  return `${file.path}:${String(first?.line ?? 1)} test.weakened.removed`
}

function count(lines: Line[], pattern: RegExp): number {
  return lines.filter((l) => pattern.test(l.text)).length
}

function span(line: Line | undefined, kind: string): string {
  return line === undefined ? `unknown:1 ${kind}` : `${line.path}:${String(line.line)} ${kind}`
}

function message(spans: number, suite: string): string {
  if (spans === 0) return 'no assertion was removed, loosened or skipped'
  return `${String(spans)} weakened span(s) carried by a ${suite} suite`
}
