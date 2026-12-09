import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Provider } from '../../providers/kind.ts'
import { allEvents, eventsOf, ofKind } from '../../store/events.ts'
import { holdOf } from '../../store/holds.ts'
import { set } from '../../store/lanes.ts'
import { briefed, dropPlan, end, putPlan } from '../../store/plans.ts'
import { readingsSince } from '../../store/readings.ts'
import { refusalRows } from '../../store/refusals.ts'
import { free, holder, take } from '../heavy.ts'
import { unhold } from '../hold.ts'
import { tick } from '../index.ts'
import { disk, exited, launched, longJobs } from '../long-job.ts'
import { memory } from '../memory.ts'
import { route } from '../next.ts'
import { rule } from '../rule.ts'
import { get, headSha, maybe, put, srcDir } from '../workspace.ts'
import { plan, stub, world, type World } from './world.ts'

const QUESTION = '# The cap\n\n**Question:** what is the cap?\n**Would be wrong if:** a page names another cap\n**Done when:** a quote names it\n'

const ASK = `${QUESTION}**Measure:** time it\n`

const JOB = '**Run:** echo measured; exit 3\n**Output:** ~/cf_work/job/\n'

/** An answer citing the job's command at `head` with `quote`. */
const cited = (head: string, quote: string): string =>
  `The job measured [source:1].\n\n---\nsources:\n  - run:\n      command: echo measured; exit 3\n      commit: ${head}\n      quote: ${quote}\n      claim: The job measured\n---\n`

beforeEach(() => {
  vi.spyOn(disk, 'gb').mockReturnValue(60)
  vi.spyOn(memory, 'mb').mockReturnValue(8192)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', dir)
  return dir
}

const researching = (ask = ASK): World => {
  const w = world()
  const { queued_at } = plan(w.db, 1)
  dropPlan(w.db, 1)
  putPlan(w.db, { id: 1, pipe_id: 1, target_id: 1, template: 'research', state: 'queued', queued_at, step: 0, retries: 0 })
  put(w.root, 1, 'ask.md', ask)
  return w
}

const FETCH = `${QUESTION}**Output:** ~/cf_work/job/\n`

/** `seat` answers each of `replies` in turn and its prompts land in `prompts`. */
const answering = (replies: string[], prompts: string[], seat = 'measurer'): Provider => ({
  name: 'claude-agent-sdk',
  fire: (packet) => {
    if (packet.prompt.includes(`# ${seat}\n`)) prompts.push(packet.prompt)
    const text = replies[prompts.length - 1] ?? ''
    return stub(text, 0, text).fire(packet)
  },
})

test('a Run reply waits on its job, then gathers with its exit', async () => {
  const out = join(home(), 'cf_work/job')
  const w = researching()
  const prompts: string[] = []
  const replies = [JOB]
  const seats = answering(replies, prompts)
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  replies.push(cited(headSha(srcDir(w.root, 1)), 'measured'))
  expect(JSON.parse(get(w.root, 1, 'job.json'))).toMatchObject({ command: 'echo measured; exit 3', out })
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([{ actor: 'started', outcome: 'pass', message: 'echo measured; exit 3' }])
  expect(plan(w.db, 1)).toMatchObject({ state: 'running', step: 1 })
  expect(route(w.db, plan(w.db, 1), new Date())).toEqual({ wait: 'long_job', on: null })
  await vi.waitFor(() => { expect(existsSync(join(out, 'job.exit'))).toBe(true) })
  await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'long_job').at(-1)).toEqual({ actor: 'exited', outcome: 'pass', message: 'exit 3' })
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).toContain(`# Long job\n\n\`echo measured; exit 3\` exited 3; its log, ${join(out, 'job.log')}, ends:\n\nmeasured`)
  expect(plan(w.db, 1).step).toBe(2)
  expect(JSON.parse(get(w.root, 1, 'runs.json'))).toEqual([{ command: 'echo measured; exit 3', output: 'measured\n' }])
  await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'check')).toMatchObject([{ outcome: 'pass' }])
})

test('a fetcher Run reply waits on its job, then gathers its exit', async () => {
  const out = join(home(), 'cf_work/job')
  const w = researching(FETCH)
  const prompts: string[] = []
  const replies = [JOB]
  const seats = answering(replies, prompts, 'fetcher')
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  replies.push(cited(headSha(srcDir(w.root, 1)), 'measured'))
  expect(eventsOf(w.db, 1, 'gather')).toMatchObject([{ outcome: 'pass', message: 'long job started: echo measured; exit 3' }])
  expect(JSON.parse(get(w.root, 1, 'job.json'))).toMatchObject({ command: 'echo measured; exit 3', out })
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([{ actor: 'started', outcome: 'pass', message: 'echo measured; exit 3' }])
  expect(route(w.db, plan(w.db, 1), new Date())).toEqual({ wait: 'long_job', on: null })
  await vi.waitFor(() => { expect(existsSync(join(out, 'job.exit'))).toBe(true) })
  await tick(w.db, w.root, seats)
  expect(prompts).toHaveLength(2)
  expect(prompts[1]).toContain(`# Long job\n\n\`echo measured; exit 3\` exited 3`)
  expect(plan(w.db, 1).step).toBe(2)
  expect(JSON.parse(get(w.root, 1, 'runs.json'))).toEqual([{ command: 'echo measured; exit 3', output: 'measured\n' }])
})

test('an Output under the measure folder is refused', () => {
  const dir = home()
  const w = researching()
  const out = join(dir, 'cf_work/measure/1/job5')
  const refused = { outcome: 'refuse', spans: ['research.long_job'],
    note: `**Output:** ${out} is under ~/cf_work/measure/1/, where the fuzz-rig checkout is cut: use ~/cf_work/out-1/` }
  expect(launched(w.db, w.root, plan(w.db, 1), '**Run:** echo measured\n**Output:** ~/cf_work/measure/1/job5/\n')).toEqual(refused)
  expect(launched(w.db, w.root, plan(w.db, 1), '**Run:** echo measured\n', out)).toEqual(refused)
  expect(existsSync(join(dir, 'cf_work'))).toBe(false)
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([])
})

test('a cite of the job with a quote not in its log is refused', async () => {
  const out = join(home(), 'cf_work/job')
  const w = researching()
  const replies = [JOB]
  const seats = answering(replies, [])
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  replies.push(cited(headSha(srcDir(w.root, 1)), 'unmeasured'))
  await vi.waitFor(() => { expect(existsSync(join(out, 'job.exit'))).toBe(true) })
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(refusalRows(w.db, 1)[0]).toMatchObject({ step: 2, span: 'research.run_missing' })
})

/** The job exits and its answer passes check, then the director rules `ruling` and the plan returns to gather. */
const ruled = async (prompts: string[], replies: string[], ruling = '**Output:** ~/cf_work/ruled/'): Promise<World> => {
  const out = join(home(), 'cf_work/job')
  const w = researching()
  const seats = answering(replies, prompts)
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  replies.push(cited(headSha(srcDir(w.root, 1)), 'measured'))
  await vi.waitFor(() => { expect(existsSync(join(out, 'job.exit'))).toBe(true) })
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'check')).toMatchObject([{ outcome: 'pass' }])
  end(w.db, 1, 'halted', 'ruled')
  rule(w.db, w.root, plan(w.db, 1), 'director', ruling)
  unhold(w.db, w.root, 1, 'director', 1)
  return w
}

test('a ruling leaving Run and Output keeps the exited job', async () => {
  const prompts: string[] = []
  const replies = [JOB]
  const w = await ruled(prompts, replies, '**Done when:** a quote names the cap in words')
  replies.push(replies[1] ?? '')
  await tick(w.db, w.root, answering(replies, prompts))
  expect(prompts).toHaveLength(3)
  expect(prompts[2]).toContain('\n\n# Long job\n\n')
  expect(JSON.parse(get(w.root, 1, 'runs.json'))).toEqual([{ command: 'echo measured; exit 3', output: 'measured\n' }])
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['started', 'exited'])
})

test('a ruling that changes the Run line drops the exited job', async () => {
  const w = await ruled([], [JOB], '**Run:** echo ruled')
  expect(exited(w.db, w.root, plan(w.db, 1))).toBeNull()
})

test('a ruling after the job exits starts a new job', async () => {
  const prompts: string[] = []
  const replies = [JOB]
  const w = await ruled(prompts, replies)
  replies.push(JOB)
  await tick(w.db, w.root, answering(replies, prompts))
  expect(prompts).toHaveLength(3)
  expect(prompts[2]).not.toContain('\n\n# Long job\n\n')
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['started', 'exited', 'started'])
  expect(JSON.parse(get(w.root, 1, 'job.json'))).toMatchObject({ out: join(process.env.HOME ?? '', 'cf_work/ruled') })
})

test('a gather with job.json gone runs without the job', async () => {
  const prompts: string[] = []
  const replies = [JOB]
  const w = await ruled(prompts, replies)
  rmSync(join(w.root, '.cf/work/1/job.json'))
  replies.push(replies[1] ?? '')
  const before = eventsOf(w.db, 1, 'gather').length
  await tick(w.db, w.root, answering(replies, prompts))
  expect(prompts).toHaveLength(3)
  expect(prompts[2]).not.toContain('\n\n# Long job\n\n')
  expect(eventsOf(w.db, 1, 'gather').slice(before)).toMatchObject([{ outcome: 'pass' }])
  expect(JSON.parse(get(w.root, 1, 'runs.json'))).toEqual([])
})

test('a cite of the old job after a ruling is refused', async () => {
  const prompts: string[] = []
  const replies = [JOB]
  const w = await ruled(prompts, replies)
  replies.push(replies[1] ?? '')
  const seats = answering(replies, prompts)
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(JSON.parse(get(w.root, 1, 'runs.json'))).toEqual([])
  expect(refusalRows(w.db, 1)[0]).toMatchObject({ span: 'research.run_missing' })
})

test('a job past research.long_job_seconds halts its plan', async () => {
  home()
  const w = researching()
  set(w.db, 'research.long_job_seconds', '0', 'ceo', '2026-11-08')
  const prompts: string[] = []
  const seats = answering(['**Run:** sleep 30\n**Output:** ~/cf_work/job/\n'], prompts)
  for (let n = 0; n < 4; n += 1) await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['started', 'walled'])
  expect(plan(w.db, 1).state).toBe('halted')
  expect(eventsOf(w.db, 1, 'halted')).toEqual([{ actor: 'tick', outcome: 'refuse', message: 'long job walled at 0s: sleep 30' }])
  expect(prompts).toHaveLength(1)
  const { pid } = JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }
  await vi.waitFor(() => { expect(() => process.kill(-pid, 0)).toThrow() })
})

const INSTALL = 'solana board 2026-12-08 install'

/** A research plan titled `title`, its `sleep 30` started into a temp folder with the wall at 0s. */
const walling = (title: string): { w: World; out: string; cwd: string } => {
  const w = researching()
  set(w.db, 'research.long_job_seconds', '0', 'ceo', '2026-11-08')
  briefed(w.db, 1, { title, what: null, why: null, ends: null })
  const out = join(home(), 'board')
  const cwd = mkdtempSync(join(tmpdir(), 'cf-cwd-'))
  launched(w.db, w.root, plan(w.db, 1), '**Run:** sleep 30\n', out, cwd)
  return { w, out, cwd }
}

const pidOf = (w: World): number => (JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }).pid

const gone = (pid: number): Promise<void> => vi.waitFor(() => { expect(() => process.kill(-pid, 0)).toThrow() })

const actors = (w: World): string[] => eventsOf(w.db, 1, 'long_job').map((e) => e.actor)

/** The install stage after one wall that followed a line added to `built.txt`, `first` the walled job's pid. */
const resumed = (): { w: World; out: string; cwd: string; first: number } => {
  const job = walling(INSTALL)
  const first = pidOf(job.w)
  writeFileSync(join(job.out, 'built.txt'), 'escrow\n')
  longJobs(job.w.db, job.w.root, new Date())
  return { ...job, first }
}

test('a walled board stage whose built.txt grew resumes once', async () => {
  const { w, out, cwd, first } = resumed()
  expect(actors(w)).toEqual(['started', 'walled', 'queued', 'started'])
  expect(eventsOf(w.db, 1, 'resumed_after_wall')).toEqual([{ actor: 'tick', outcome: 'pass', message: 'walled at 0s after adding rows: sleep 30' }])
  expect(JSON.parse(get(w.root, 1, 'job.json'))).toMatchObject({ command: 'sleep 30', out, cwd, rows: { 'built.txt': 1 } })
  expect(plan(w.db, 1)).toMatchObject({ state: 'queued', step: 0 })
  const second = pidOf(w)
  process.kill(-second, 'SIGKILL')
  await Promise.all([gone(first), gone(second)])
})

test('a second wall halts the resumed board stage', async () => {
  const { w, out, first } = resumed()
  const second = pidOf(w)
  writeFileSync(join(out, 'built.txt'), 'escrow\nvault\n')
  longJobs(w.db, w.root, new Date())
  expect(actors(w)).toEqual(['started', 'walled', 'queued', 'started', 'walled'])
  expect(plan(w.db, 1).state).toBe('halted')
  expect(eventsOf(w.db, 1, 'halted')).toEqual([{ actor: 'tick', outcome: 'refuse', message: 'long job walled at 0s: sleep 30' }])
  expect(eventsOf(w.db, 1, 'resumed_after_wall')).toHaveLength(1)
  await Promise.all([gone(first), gone(second)])
})

test.each([
  { name: 'a board stage that walls with no new rows halts', title: INSTALL, built: '', bare: false },
  { name: 'a walled plan outside the board halts though rows grew', title: 'the cap', built: 'escrow\n', bare: false },
  { name: 'a walled board stage whose job.json has no rows halts', title: INSTALL, built: 'escrow\n', bare: true },
])('$name', async ({ title, built, bare }) => {
  const { w, out } = walling(title)
  const pid = pidOf(w)
  if (bare) put(w.root, 1, 'job.json', JSON.stringify({ ...JSON.parse(get(w.root, 1, 'job.json')) as object, rows: undefined }))
  writeFileSync(join(out, 'built.txt'), built)
  longJobs(w.db, w.root, new Date())
  expect(actors(w)).toEqual(['started', 'walled'])
  expect(plan(w.db, 1).state).toBe('halted')
  expect(eventsOf(w.db, 1, 'resumed_after_wall')).toEqual([])
  await gone(pid)
})

/** A job that prints `set` when it sees an OAuth token, run with the token only in a 600 `CF_ENV_FILE` and `ANTHROPIC_BASE_URL` at `base`. */
const credentialed = async (base: string): Promise<{ w: World; log: string }> => {
  const out = join(home(), 'cf_work/job')
  const file = join(mkdtempSync(join(tmpdir(), 'cf-env-')), 'env')
  writeFileSync(file, 'CLAUDE_CODE_OAUTH_TOKEN=tok-long-job-test\n')
  chmodSync(file, 0o600)
  vi.stubEnv('CF_ENV_FILE', file)
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '')
  vi.stubEnv('ANTHROPIC_BASE_URL', base)
  const w = researching()
  const seats = answering(['**Run:** echo "${CLAUDE_CODE_OAUTH_TOKEN:+set}"\n**Output:** ~/cf_work/job/\n'], [])
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  await vi.waitFor(() => { expect(existsSync(join(out, 'job.exit'))).toBe(true) })
  return { w, log: readFileSync(join(out, 'job.log'), 'utf8') }
}

test('a long job sees the host credential and never records it', async () => {
  const { w, log } = await credentialed('')
  expect(log).toBe('set\n')
  expect(get(w.root, 1, 'job.json')).not.toContain('tok-long-job-test')
  expect(JSON.stringify(allEvents(w.db))).not.toContain('tok-long-job-test')
})

test('a long job aimed at another endpoint gets no OAuth token', async () => {
  const { log } = await credentialed('https://proxy.example')
  expect(log).toBe('\n')
})

test('a held heavy slot queues the job and route waits long_job', async () => {
  const out = join(home(), 'cf_work/job')
  take('hand', process.pid)
  const w = researching(FETCH)
  const seats = answering([JOB], [], 'fetcher')
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'gather')).toMatchObject([{ outcome: 'pass', message: 'long job queued for the heavy slot: echo measured; exit 3' }])
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([{ actor: 'queued', outcome: 'pass', message: 'echo measured; exit 3' }])
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
  expect(existsSync(join(out, 'job.log'))).toBe(false)
  expect(route(w.db, plan(w.db, 1), new Date())).toEqual({ wait: 'long_job', on: null })
  free(spawnSync('true').pid)
  expect(holder()).toMatchObject({ pid: process.pid, label: 'hand' })
})

test('the oldest queued plan starts first when the slot frees', () => {
  const dir = home()
  const w = researching()
  set(w.db, 'research.long_job_seconds', '0', 'ceo', '2026-11-08')
  const { queued_at } = plan(w.db, 1)
  for (const id of [2, 3, 4]) putPlan(w.db, { id, pipe_id: 1, target_id: 1, template: 'research', state: 'queued', queued_at, step: 0, retries: 0 })
  const cwd = mkdtempSync(join(tmpdir(), 'cf-cwd-'))
  for (const [id, command] of [[3, 'sleep 30'], [4, 'echo 4'], [2, 'echo 2'], [1, 'echo 1']] as const) {
    launched(w.db, w.root, plan(w.db, id), `**Run:** ${command}\n`, join(dir, `job${String(id)}`), cwd)
  }
  end(w.db, 4, 'halted', 'ended')
  longJobs(w.db, w.root, new Date())
  const actors = (id: number): string[] => eventsOf(w.db, id, 'long_job').map((e) => e.actor)
  expect([3, 2, 1, 4].map(actors)).toEqual([['started', 'walled'], ['queued', 'started'], ['queued'], ['queued']])
  const { pid } = JSON.parse(get(w.root, 2, 'job.json')) as { pid: number }
  expect(holder()).toMatchObject({ pid, label: 'plan 2: echo 2' })
})

test('a job under 50 GB free is held for the COO and never spawns', async () => {
  const out = join(home(), 'cf_work/job')
  vi.spyOn(disk, 'gb').mockReturnValue(40)
  const w = researching()
  const seats = answering([JOB], [])
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(plan(w.db, 1).state).toBe('blocked_on_ceo')
  expect(holdOf(w.db, 1)).toMatchObject({ held_by: 'coo', held_why: expect.stringContaining('40 GB free') as string })
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
  expect(existsSync(join(out, 'job.log'))).toBe(false)
  expect(eventsOf(w.db, 1, 'long_job').at(-1)?.actor).toBe('held')
  expect(holder()).toBeNull()
})

test('a queued job under 50 GB free is held when the slot frees', () => {
  const dir = home()
  const w = researching()
  take('hand', process.pid)
  launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
  free(process.pid)
  vi.spyOn(disk, 'gb').mockReturnValue(40)
  longJobs(w.db, w.root, new Date())
  expect(plan(w.db, 1).state).toBe('blocked_on_ceo')
  expect(holdOf(w.db, 1)).toMatchObject({ held_by: 'coo', held_why: expect.stringContaining('40 GB') as string })
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'held'])
  expect(holder()).toBeNull()
})

test('a long job under the memory floor stays queued, then starts', () => {
  const dir = home()
  const w = researching()
  vi.spyOn(memory, 'mb').mockReturnValue(3000)
  launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
  expect(maybe(w.root, 1, 'queued.json')).not.toBeNull()
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
  expect(plan(w.db, 1)).toMatchObject({ state: 'queued', retries: 0 })
  longJobs(w.db, w.root, new Date())
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued'])
  vi.spyOn(memory, 'mb').mockReturnValue(8192)
  longJobs(w.db, w.root, new Date())
  expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'started'])
})

test('a queued job records its heavy slot wait once', () => {
  const dir = home()
  const w = researching()
  vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00.000Z'), toFake: ['Date'] })
  try {
    take('hand', process.pid)
    launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
    expect(readingsSince(w.db, 'slot_wait', '')).toEqual([])
    free(process.pid)
    longJobs(w.db, w.root, new Date(Date.now() + 60_000))
    expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'started'])
    free((JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }).pid)
    expect(take('plan 1: echo 1')).toBe(true)
    free(process.pid)
    expect(readingsSince(w.db, 'slot_wait', '')).toEqual([
      { at: '2026-12-04T10:00:00.000Z', reading: 'slot_wait', cause: 'heavy_slot', value: 60, detail: 'plan 1: echo 1' },
    ])
  } finally {
    vi.useRealTimers()
  }
})

test('a wait refused after the tick began records 0 seconds', () => {
  const dir = home()
  const w = researching()
  vi.useFakeTimers({ now: new Date('2026-12-04T10:00:00.000Z'), toFake: ['Date'] })
  try {
    take('hand', process.pid)
    launched(w.db, w.root, plan(w.db, 1), '**Run:** echo 1\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
    free(process.pid)
    longJobs(w.db, w.root, new Date(Date.now() - 60_000))
    expect(eventsOf(w.db, 1, 'long_job').map((e) => e.actor)).toEqual(['queued', 'started'])
    free((JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }).pid)
    expect(readingsSince(w.db, 'slot_wait', '')).toEqual([
      { at: '2026-12-04T10:00:00.000Z', reading: 'slot_wait', cause: 'heavy_slot', value: 0, detail: 'plan 1: echo 1' },
    ])
  } finally {
    vi.useRealTimers()
  }
})

test('at 60 GB free the job starts', async () => {
  home()
  const w = researching()
  const seats = answering([JOB], [])
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'long_job').at(-1)?.actor).toBe('started')
  expect(JSON.parse(get(w.root, 1, 'job.json'))).toMatchObject({ pid: expect.any(Number) as number })
})

test('a heavy slot with a dead pid is cleared and taken', () => {
  const dir = home()
  const lock = join(dir, 'cf_v2/.cf/heavy.lock')
  mkdirSync(lock, { recursive: true })
  writeFileSync(join(lock, 'pid'), `${String(spawnSync('true').pid)}\n`)
  const w = researching()
  launched(w.db, w.root, plan(w.db, 1), '**Run:** echo measured\n', join(dir, 'job'), mkdtempSync(join(tmpdir(), 'cf-cwd-')))
  const { pid } = JSON.parse(get(w.root, 1, 'job.json')) as { pid: number }
  expect(readFileSync(join(lock, 'pid'), 'utf8')).toBe(`${String(pid)}\n`)
  expect(readFileSync(join(lock, 'label'), 'utf8')).toBe('plan 1: echo measured\n')
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([{ actor: 'started', outcome: 'pass', message: 'echo measured' }])
})

test('take is refused under host.min_free_mb and allowed over it', () => {
  home()
  const w = researching()
  vi.spyOn(memory, 'mb').mockReturnValue(3000)
  expect(take('hand', process.pid, new Date(), undefined, w.db)).toBe(false)
  expect(holder()).toBeNull()
  expect(ofKind(w.db, 'memory_wait')).toHaveLength(1)
  vi.spyOn(memory, 'mb').mockReturnValue(4096)
  expect(take('hand', process.pid, new Date(), undefined, w.db)).toBe(true)
  expect(holder()).toMatchObject({ pid: process.pid, label: 'hand' })
})

test.each([
  ['measurer', '', ASK], ['measurer', '**Output:** /tmp/x\n', ASK], ['fetcher', '', FETCH], ['fetcher', '**Output:** /tmp/x\n', FETCH],
])('a %s Run reply with Output %j is refused', async (seat, output, ask) => {
  home()
  const w = researching(ask)
  const seats = answering([`**Run:** echo measured\n${output}`], [], seat)
  await tick(w.db, w.root, seats)
  await tick(w.db, w.root, seats)
  expect(eventsOf(w.db, 1, 'gather')).toMatchObject([{ outcome: 'refuse', message: '**Run:** needs an **Output:** folder under ~/cf_work/' }])
  expect(eventsOf(w.db, 1, 'long_job')).toEqual([])
  expect(maybe(w.root, 1, 'job.json')).toBeNull()
})
