const RULED = /^## (?:Ruling|Answer from the director)/

const PHRASE = /latest stable/i

/** The question for the director when the ask pins a dependency at "latest stable" and no later answer gives a version and a sha. */
export function unpinned(ask: string): string | null {
  const sections = ask.split(/^(?=## )/m)
  const at = sections.findLastIndex((s) => !RULED.test(s) && PHRASE.test(s))
  if (at < 0) return null
  if (sections.slice(at + 1).some((s) => RULED.test(s) && /\b[0-9a-f]{40}\b/.test(s) && /\d+\.\d+/.test(s))) return null
  const line = (sections[at] ?? '').split('\n').find((l) => PHRASE.test(l))?.trim() ?? ''
  return `the ask pins a dependency at the latest stable, which the brief writer cannot look up: give its version and the 40-hex commit its release tag points at (${line})`
}
