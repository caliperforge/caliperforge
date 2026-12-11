import { section } from './brief.ts'
import { FORK } from './workspace.ts'

const HARNESS: Record<string, string[]> = {
  [`${FORK}/keychain-diff`]: ['Bash(go build:*)', 'Bash(go test:*)', 'Bash(time:*)', 'Bash($TMPDIR:*)', 'Bash(cargo build --release:*)',
    'Bash(./gradlew :adapters:kotlin:installDist)', 'Bash(npm ci)', 'Bash(cargo build --manifest-path prototypes/mldsa-signer-rs/Cargo.toml:*)',
    'Bash(cargo test --manifest-path prototypes/mldsa-signer-rs/Cargo.toml:*)', 'Bash(cargo run --manifest-path prototypes/mldsa-signer-rs/Cargo.toml:*)',
    'Bash(npm --prefix prototypes/upstream-pqc/ts ci)', 'Bash(npm --prefix prototypes/upstream-pqc/ts run test)',
    'Bash(npm --prefix prototypes/upstream-pqc/ts run test --:*)'],
  [`${FORK}/fuzz-rig`]: ['Bash(npm test:*)', 'Bash(node src/cli.ts solana-install:*)'],
}

/** Only a hand-edited issue.md carries such a line: `carried` holds the brief writer's Standing to `STANDING`. */
export function granted(issue: string): string[] {
  const lines = section(issue, '## Standing').split('\n').filter((line) => /\bmay run only\b/.test(line))
  return [...new Set(lines.flatMap((line) => line.match(/`[^`]+`/g) ?? []))].map((span) => `Bash(${span.slice(1, -1)})`)
}

export function harness(repo: string): string[] {
  return HARNESS[repo] ?? []
}

export function told(repo: string): string {
  const commands = harness(repo).map((tool) => `\`${tool.slice('Bash('.length, -1).replace(/:\*$/, ' …')}\``)
  return commands.length === 0 ? ''
    : `\n\nOn this checkout you may also run, beyond your profile's own commands and each one unchained: ${commands.join(', ')}.`
}
