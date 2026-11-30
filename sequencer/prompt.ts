import type { Fired } from '../providers/kind.ts'

export const PROMPT = 400 * 1024

/** The stop a prompt over `PROMPT` bytes gets instead of a fire, naming the bytes each part took. */
export function tooLong(atlas: string, rules: string, issue: string, transcript: string): Fired {
  const bytes = (text: string): string => String(Buffer.byteLength(text, 'utf8'))
  return { text: '', transcript_path: transcript, usage: { input: 0, cache: 0, output: 0 }, seconds: 0, ended: 'stopped', exit: 1, denials: 0,
    stop_reason: `prompt.too_long: map ${bytes(atlas)} bytes, rules ${bytes(rules)} bytes, issue ${bytes(issue)} bytes` }
}
