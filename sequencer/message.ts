import { profile, type Profile } from '../store/profile.ts'
import type { Outcome } from './kind.ts'
import { prTitle } from './pr.ts'
import { clean } from './shape.ts'
import { get, put } from './workspace.ts'

/** The PR title over the first line of the body's Summary, else its first paragraph that is no heading, cleaned as `messageOf` cleans. */
export function prMessage(title: string, text: string, rules: Profile | null = null): string {
  const trailer = rules?.ai_trailer === true ? rules.trailer ?? '' : ''
  return [clean(title, rules), clean(summaryOf(text), rules), trailer].filter((p) => p !== '').join('\n\n')
}

export function outgoing(root: string, plan: number, repo: string, text: string): string {
  return prMessage(prTitle(root, plan), text, profile(root, repo, plan))
}

/** A title or summary line `clean` takes a reference out of goes back to the brief writer rather than out as a broken sentence. */
export function stripped(root: string, plan: number, text: string, rules: Profile | null): Outcome | null {
  const broken = [prTitle(root, plan), summaryOf(text)].filter((s) => clean(s, rules) !== s.replace(/\s+/g, ' ').trim())
  if (broken.length === 0) return null
  put(root, plan, 'brief.refused.md', get(root, plan, 'issue.md'))
  const note = `commit message: ${broken.map((s) => `"${s}" goes out as "${clean(s, rules)}"`).join('; ')}: rewrite the line without the number`
  return { outcome: 'refuse', spans: ['commit.message'], to: 1, note, message: note }
}

function summaryOf(text: string): string {
  return /^## Summary$(?:\n(?!## ).*)*?\n- (.*)$/m.exec(text)?.[1] ?? text.split(/\n\s*\n/).find((p) => !p.startsWith('#')) ?? ''
}
