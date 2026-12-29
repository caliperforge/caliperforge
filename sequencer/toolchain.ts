import type { Ran, Run } from './checks.ts'
import type { Gate } from './gates.ts'

const MSRV = /^error: rustc (\S+) is not supported by the following packages:\n\s+(\S+) requires rustc (\S+)/m

const RUSTFMT = /^error: 'cargo-fmt' is not installed for the toolchain '([^']+)'/m

const UPDATE = ['update', 'stable', '--no-self-update']

/** A cargo gate refused for the host's rustc or for a toolchain without rustfmt, run once more after rustup mends it. */
export function current(gate: Gate, ran: Ran, run: Run, cwd: string, said?: (line: string) => void): Ran {
  if (gate.bin !== 'cargo' || ran.ok) return ran
  const found = MSRV.exec(ran.output)
  if (found !== null) {
    const [, old = '', pkg = '', needed = ''] = found
    return mended(gate, UPDATE, `rustc ${old} is older than ${pkg} needs (${needed}): rustup updated stable`, run, cwd, said)
  }
  const toolchain = RUSTFMT.exec(ran.output)?.[1]
  if (toolchain === undefined) return ran
  return mended(gate, ['component', 'add', '--toolchain', toolchain, 'rustfmt'], `rustfmt is not installed for ${toolchain}: rustup added it`, run, cwd, said)
}

function mended(gate: Gate, args: string[], line: string, run: Run, cwd: string, said?: (line: string) => void): Ran {
  const fixed = run(args, cwd, 'rustup')
  if (!fixed.ok) return { ok: false, code: fixed.code, output: `rustup ${args.join(' ')} exited ${fixed.code}\n${fixed.output}` }
  said?.(line)
  return run(gate.args, cwd, gate.bin)
}
