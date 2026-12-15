import type { Fired } from '../providers/kind.ts'
import { inlined } from '../runner/inlined.ts'

export const PROMPT = 400 * 1024

/** `head` over the diff, inlined within what `beside` leaves of `PROMPT / 2`. */
export function fitted(head: string, diff: string, beside: string): string {
  return `${head}\n\n\`\`\`\`diff\n${inlined(diff, PROMPT / 2 - Buffer.byteLength(beside, 'utf8'))}\n\`\`\`\``
}

/** The stop a prompt over `PROMPT` bytes gets instead of a fire, naming the bytes each part took. */
export function tooLong(atlas: string, rules: string, issue: string, transcript: string): Fired {
  const bytes = (text: string): string => String(Buffer.byteLength(text, 'utf8'))
  return { text: '', transcript_path: transcript, usage: { input: 0, cache: 0, output: 0 }, seconds: 0, ended: 'stopped', exit: 1, denials: 0,
    stop_reason: `prompt.too_long: map ${bytes(atlas)} bytes, rules ${bytes(rules)} bytes, issue ${bytes(issue)} bytes` }
}
