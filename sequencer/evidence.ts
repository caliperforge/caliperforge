import { inlined } from '../runner/inlined.ts'
import type { Db } from '../store/index.ts'
import { lastTranscript } from '../store/runs.ts'
import { outputs } from '../store/transcript.ts'
import { section } from './brief.ts'
import { get } from './workspace.ts'

/** What a tool-less step-2 turn has to judge each case by. */
export function evidence(db: Db, root: string, plan: number, diff: string): string {
  const runs = outputs(lastTranscript(db, plan, 2)).map((r) => `\`${r.command}\`\n\n\`\`\`\`\n${r.output.split('\n').slice(-40).join('\n')}\n\`\`\`\``)
  return `# Cases\n\n${section(get(root, plan, 'issue.md'), '## Cases').trim()}\n\n# Your diff\n\n\`\`\`\`diff\n${inlined(diff)}\n\`\`\`\`\n\n# Your test runs\n\n${runs.length === 0 ? 'none' : runs.join('\n\n')}`
}
