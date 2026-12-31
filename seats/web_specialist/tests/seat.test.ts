import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../../checks/sqlite.ts'
import { gate } from '../../../providers/claude-agent-sdk/index.ts'
import { authority } from '../../../rails/authority/index.ts'
import { packet, refuse } from '../../../runner/index.ts'
import { seat } from '../../../runner/rules.ts'
import { languageSeat } from '../../../runner/tests/language-seat.ts'
import { kernelPlan } from '../../../sequencer/home.ts'
import { fenceFor, languageFor } from '../../../sequencer/route.ts'
import { record } from '../../../store/files.ts'
import { planById, putPlan } from '../../../store/plans.ts'
import { builder } from '../../../templates/pr-path.ts'

const root = join(import.meta.dirname, '../../..')

languageSeat({
  seat: 'web_specialist',
  language: 'web',
  model: 'claude-opus-5-6',
  commands: ['Bash(node --check:*)', 'Bash(node --test:*)', 'Bash(git log:*)', 'Bash(git submodule add:*)', 'Bash(gh api:*)'],
  allowed: ['node --check public/app.js', 'node --test public/app.test.mjs', 'git log --numstat main', 'gh api repos/x/y/actions/runs'],
  listed: 'public/app.js',
  beside: 'public/index.html',
})

test('the gate admits a gh api GET and refuses gh api writes', () => {
  const { manifest, prompt } = seat(root, 'web_specialist')
  const p = packet(manifest, prompt, '', '', root, join(root, 'x.transcript.jsonl'))
  const ran = (command: string) =>
    gate(p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } } as never)
  expect(ran('gh api repos/x/y/actions/runs')).toEqual({ continue: true })
  for (const command of ['gh api -X POST repos/x/y/issues', 'gh api repos/x/y/issues -f title=t']) {
    expect(ran(command)).toMatchObject({ continue: true, hookSpecificOutput: { permissionDecision: 'deny',
      permissionDecisionReason: `ruling:seat.tools refuses ${JSON.stringify(command)}: gh runs only as a gh api GET read` } })
  }
})

test('D3 the six checks come before the answer fence', () => {
  const [rules] = seat(root, 'web_specialist').prompt.split(/^Answer the /m)
  for (const line of [
    '- No catch-all "other" or "no target" grouping; every item is named from labelled data.',
    '- An issue number is never small and grey.',
    '- Long text expands and is never cut off.',
    '- A job page opens with the ask or the decision.',
    '- Every chart value is labelled.',
    '- Costs are in tokens, broken down by type.',
  ]) expect(rules).toContain(`\n${line}\n`)
})

test('the prompt names the submodule commands and their condition', () => {
  const prompt = seat(root, 'web_specialist').prompt.replace(/\s+/g, ' ')
  for (const phrase of ['`node --test`', '`git log`', 'only when the brief lists', '`git submodule add <url> <path>`', '`git submodule update --init <path>`', '`git -C <path> checkout <sha>`',
    '`git submodule set-url <path> <url>`', '`git -C <path> fetch <url> <sha>`', 'the last three also when',
    'the index already holds it as a gitlink']) expect(prompt).toContain(phrase)
})

const SITE = ['index.html', 'src/nav.ts']
const hunks = (paths: string[]) => paths.map((p) => `--- a/${p}\n+++ b/${p}\n@@ -1,1 +1,1 @@\n+x\n`).join('')

function site(files = SITE) {
  const db = fresh(join(root, 'schema'))
  putPlan(db, { id: 1, pipe_id: 1, lane: 'site', seat: 'web_specialist', target_id: null, template: 'pr_path', state: 'running', queued_at: '2026-10-14', step: 0, retries: 0,
    origin: 'https://github.com/caliperforge/site/issues/1' })
  record(db, 1, files.map((path) => ({ path, is_new: false })))
  return { db, src: mkdtempSync(join(tmpdir(), 'site-')), fence: fenceFor(db, 1, seat(root, 'web_specialist').manifest.write_paths) }
}

test('1156c D1 a site plan routes to web_specialist', () => {
  const { db, src } = site()
  const plan = planById(db, 1)
  expect(kernelPlan(plan)).toBe(false)
  expect(builder(languageFor(db, plan, src))).toBe('web_specialist')
})

test('1156c D2 the listed site files are admitted', () => {
  const { src, fence } = site()
  expect(fence).toEqual(SITE)
  for (const path of SITE) expect(refuse(src, fence, path)).toBeNull()
  expect(authority(root, 'web_specialist', hunks(SITE), false, fence)).toMatchObject({ outcome: 'pass' })
})

test('1156c D3 a write outside the site files is refused', () => {
  const { src, fence } = site()
  for (const path of ['../caliperforge/cli/cf.ts', 'blog/index.html']) expect(refuse(src, fence, path)).toMatchObject({ origin_ref: 'seat.write_paths' })
  expect(authority(root, 'web_specialist', hunks(['blog/index.html']), false, fence)).toMatchObject({ outcome: 'refuse',
    spans: ['blog/index.html:1 authority.write_paths'] })
})

test('authority passes a listed gitlink, refuses an unlisted one', () => {
  const gitlink = '--- /dev/null\n+++ b/site/sky-ui\n@@ -0,0 +1 @@\n+Subproject commit 2f257aae\n'
  const diff = `${hunks(['.gitmodules'])}${gitlink}`
  expect(authority(root, 'web_specialist', diff, false, site(['.gitmodules', 'site/sky-ui']).fence)).toMatchObject({ outcome: 'pass' })
  expect(authority(root, 'web_specialist', diff, false, site(['.gitmodules']).fence)).toMatchObject({ outcome: 'refuse',
    spans: ['site/sky-ui:1 authority.write_paths'] })
})

test('1156c D4 the prompt says caliperforge/site is public', () => {
  expect(seat(root, 'web_specialist').prompt).toContain(
    'On caliperforge/site, a public repository, nothing you write names a cost, a price, a funder, a person or a pay-catalog finding.')
})
