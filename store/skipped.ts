import { LOCKED } from './timed.ts'

/** Runs a lease beat; a store too busy for it waits for the next beat, `seconds` on, and any other error is thrown. */
export function skipped(beat: () => void, plan: number, seconds: number): void {
  try {
    beat()
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes(LOCKED)) throw e
    process.stderr.write(`cf: store busy at the lease beat plan ${String(plan)}, next beat in ${String(seconds)} s\n`)
  }
}
