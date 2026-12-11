import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Read } from '../../cli/gh.ts'
import { gate, readOutside } from '../../providers/claude-agent-sdk/index.ts'
import type { Packet, Provider } from '../../providers/kind.ts'
import { CAP_MAX } from '../../runner/packet.ts'
import { posts } from '../../store/desk.ts'
import { eventsOf, kindsOf, runAt, runRows } from '../../store/events.ts'
import { addRule } from '../../store/index.ts'
import { get, LANE, set } from '../../store/lanes.ts'
import { returnToLane } from '../../store/holds.ts'
import { reader } from '../../store/metrics.ts'
import { dropPlan, end, held, planById, planRows, putPlan } from '../../store/plans.ts'
import { fingerprint, refusalsOf, refused, WHY } from '../../store/refusals.ts'
import { pending } from '../../store/transcript.ts'
import { answered, check, drafted, gather, question, record, sourced } from '../../templates/research.ts'
import { hold } from '../hold.ts'
import { tick } from '../index.ts'
import { disk, longJobs } from '../long-job.ts'
import { memory } from '../memory.ts'
import type { Wire } from '../push.ts'
import { rule } from '../rule.ts'
import { output } from '../output.ts'
import { mapOf } from '../steps.ts'
import { drop, headSha, maybe, planDir, put, srcDir } from '../workspace.ts'
import { git } from './bases.ts'
import { PASS, plan, stub, watched, world, type World } from './world.ts'

const ASK = '# The cap\n\n**Question:** what is the cap?\n**Would be wrong if:** a page names another cap\n**Done when:** a quote names it\n'

const SECTIONS = '\n\n## Would be wrong if\n\nNo page names another cap [source:1].\n\n## Still unknown\n\nWhen the cap last moved.'

const source = (quote: string): string =>
  `The cap is 3 [source:1].${SECTIONS}\n\n---\nsources:\n  - url: https://a.example/doc\n    fetched_at: 2026-10-04T10:00:00Z\n${quote}    claim: The cap is 3\n---\n`

const FOUND = source('    quote: The cap is 3.\n')

const REFUSE = 'The answer goes past its quote.\n\n---\noutcome: refuse\nclass: correctness\nspans:\n  - answer.md:1\n---\n'

const researching = (ask = ASK, target_id: number | null = 1, origin: string | null = null): World => {
  const w = world()
  const { queued_at } = plan(w.db, 1)
  dropPlan(w.db, 1)
  putPlan(w.db, { id: 1, pipe_id: 1, target_id, template: 'research', state: 'queued', queued_at, step: 0, retries: 0,
    ...(origin === null ? {} : { origin, lane: 'research', seat: LANE.research.seat }) })
  put(w.root, 1, 'ask.md', ask)
  set(w.db, 'science.dir', mkdtempSync(join(tmpdir(), 'cf-science-')), 'ceo', '2026-10-05')
  return w
}

/** The researcher answers `reply`; every other seat answers `verdict`. */
const seats = (reply: string, verdict = PASS): Provider => ({
  name: 'claude-agent-sdk',
  fire: (packet) => stub(reply, 0, packet.prompt.includes('# researcher\n') ? reply : verdict).fire(packet),
})

const ran = (w: World): string[] => runRows(w.db).map((r) => r.seat)

let fetched = vi.fn<typeof fetch>()

beforeEach(() => {
  fetched = vi.fn<typeof fetch>(() => Promise.resolve(new Response('The cap\n  is 3.')))
  vi.stubGlobal('fetch', fetched)
  vi.spyOn(disk, 'gb').mockReturnValue(60)
  vi.spyOn(memory, 'mb').mockReturnValue(8192)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const SOURCES = JSON.stringify([{ url: 'https://a.example/doc', fetched_at: '2026-10-04T10:00:00Z', quote: 'The cap is 3.', claim: 'The cap is 3' }])

const checked = (answer: string, sources = SOURCES, ask = ASK, w = researching(ask)): ReturnType<typeof check> => {
  put(w.root, 1, 'sources.json', sources)
  put(w.root, 1, 'answer.md', answer)
  return check(w.db, w.root, plan(w.db, 1))
}

test('D1: a full ask walks question to record and is done', async () => {
  const w = researching()
  for (let n = 0; n < 6 && plan(w.db, 1).state !== 'done'; n += 1) await tick(w.db, w.root, seats(FOUND))
  expect(plan(w.db, 1).state).toBe('done')
  expect(kindsOf(w.db, 1)).toEqual(['question', 'gather', 'check', 'review', 'record'].map((kind) => ({ kind, outcome: 'pass' })))
  expect(ran(w)).toEqual(['researcher', 'senior_review'])
  for (const name of ['question.json', 'sources.json', 'answer.md', 'review.md']) expect(maybe(w.root, 1, name)).not.toBeNull()
  expect(maybe(w.root, 1, 'answer.md')).toBe(`The cap is 3 [source:1].${SECTIONS}`)
})

test('check: two claims on one page pass, fetched once', async () => {
  expect(await checked('# Cap\n\nThe cap is 3 [source:1]. It is 3. [source:1]')).toMatchObject({ outcome: 'pass' })
  expect(fetched).toHaveBeenCalledTimes(1)
})

test('check: a quote not on the page is quote_missing', async () => {
  fetched.mockResolvedValue(new Response('The cap is 4.'))
  expect(await checked('The cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'refuse', spans: ['research.quote_missing'], note: expect.stringContaining('"The cap is 3 [source:1]." (https://a.example/doc)') as unknown })
})

test('check: an unmarked sentence is unsourced, unfetched', async () => {
  expect(await checked('The cap is 3 [source:1]. It never moves.'))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
  expect(await checked('The cap is 3 [source:2].')).toMatchObject({ spans: ['research.unsourced'] })
  expect(fetched).not.toHaveBeenCalled()
})

const after = (span: string | null): World => {
  const w = researching()
  if (span !== null) refused(w.db, { plan: 1, step: 2, fingerprint: fingerprint(2, [span]), diff: null, span })
  return w
}

test('stated D1: a second quote_missing states it with its URL', async () => {
  fetched.mockResolvedValue(new Response('The cap is 4.'))
  const w = after('research.quote_missing')
  expect(await checked('The maintainer wrote "the cap is 3" [source:1].', SOURCES, ASK, w)).toEqual({ outcome: 'pass', spans: [],
    note: 'quote not on the page again, stated plainly with its URL for "The maintainer wrote "the cap is 3" [source:1]." (https://a.example/doc)' })
  expect(maybe(w.root, 1, 'answer.md')).toBe('The maintainer wrote the cap is 3 (https://a.example/doc) [source:1].')
})

test('stated D2: a table row loses its quotes, its URL not doubled', async () => {
  fetched.mockResolvedValue(new Response('The cap is 4.'))
  const w = after('research.quote_missing')
  expect(await checked('| Cap | Where |\n|---|---|\n| 3 | "x" https://a.example/doc |', SOURCES, ASK, w)).toMatchObject({ outcome: 'pass' })
  expect(maybe(w.root, 1, 'answer.md')).toBe('| Cap | Where |\n|---|---|\n| 3 | x https://a.example/doc |')
})

test.each([null, 'research.unsourced', 'senior_review'])('stated D3: after %s, a missing quote refuses', async (span) => {
  fetched.mockResolvedValue(new Response('The cap is 4.'))
  const w = after(span)
  expect(await checked('The cap is "3" [source:1].', SOURCES, ASK, w)).toMatchObject({ outcome: 'refuse', spans: ['research.quote_missing'] })
  expect(maybe(w.root, 1, 'answer.md')).toBe('The cap is "3" [source:1].')
})

test('stated D4: after quote_missing an unsourced line refuses', async () => {
  const w = after('research.quote_missing')
  expect(await checked('The cap is "3" [source:1]. It never moves.', SOURCES, ASK, w))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
  expect(maybe(w.root, 1, 'answer.md')).toBe('The cap is "3" [source:1]. It never moves.')
})

test('check D1: a code span holding ... is one sentence', async () => {
  const quote = 'pnpm install && pnpm --filter @ultrafuzz/cli... build'
  serve(quote)
  expect(await checked('Build it with `pnpm install` then `pnpm --filter @ultrafuzz/cli... build` [source:1].', quoted('https://a.example/doc', quote)))
    .toEqual({ outcome: 'pass', spans: [], note: '1 sentence(s) checked against 1 url(s)' })
})

test('check D2: a split outside a code span still falls', async () => {
  expect(await checked('Run `a. b` now [source:1]. It never moves.'))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
})

const QUOTED = 'It looks like some commits lost verified signatures. I\'ll need those repushed to be able to merge.'

test('check D3: a closed straight quote is one sentence', async () => {
  expect(await checked(`the maintainer wrote "${QUOTED}" [source:1].`))
    .toEqual({ outcome: 'pass', spans: [], note: '1 sentence(s) checked against 1 url(s)' })
})

test('check D4: a closed curly quote is one sentence', async () => {
  expect(await checked(`the maintainer wrote “${QUOTED}” [source:1]. It never moves.`))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
})

test('check D5: an unclosed quote still splits', async () => {
  expect(await checked('He said "it works [source:1]. It never moves.'))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
})

test('check: a 404 is a dead source', async () => {
  fetched.mockResolvedValue(new Response('', { status: 404 }))
  expect(await checked('The cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'refuse', spans: ['research.dead_source'], note: 'dead source: https://a.example/doc (404)' })
})

const serve = (body: string | Uint8Array<ArrayBuffer>, type?: string): void => {
  fetched.mockImplementation(() => Promise.resolve(new Response(body, type === undefined ? {} : { headers: { 'content-type': type } })))
}

const quoted = (url: string, quote: string): string => JSON.stringify([{ url, fetched_at: '2026-10-04T10:00:00Z', quote, claim: 'c' }])

const JOB = 'https://github.com/o/r/actions/runs/2/job/1'

/** A gh on PATH that runs `script`. */
const gh = (script: string): void => {
  const bin = mkdtempSync(join(tmpdir(), 'cf-gh-'))
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`)
}

test('a quote cited to a job page is checked against its log', async () => {
  gh('[ "$*" = "api repos/o/r/actions/jobs/1/logs" ] && printf "2026-11-16T10:00:00Z phase 5:\\n  12 rows\\n"')
  expect(await checked('Phase 5 wrote 12 rows [source:1].', quoted(JOB, 'phase 5: 12 rows'))).toMatchObject({ outcome: 'pass' })
  expect(fetched).not.toHaveBeenCalled()
})

test('a job log gh cannot read is a dead source', async () => {
  gh('echo "HTTP 404: Not Found" >&2\nexit 1')
  expect(await checked('Phase 5 wrote 12 rows [source:1].', quoted(JOB, 'phase 5: 12 rows')))
    .toMatchObject({ outcome: 'refuse', spans: ['research.dead_source'], note: expect.stringContaining(`dead source: ${JOB} (`) as unknown })
})

const SINCE = 'The schema moved on 2026-12-02 [source:1].'

const VERSION = 'Run `cf map` on v11.2 [source:1].'

test.each([
  [SINCE, `"2026-12-02" in "${SINCE}"`],
  [VERSION, `"cf map" in "${VERSION}", "11.2" in "${VERSION}"`],
])('a token off its cited quote is refused: %s', async (answer, missing) => {
  expect(await checked(answer)).toEqual({ outcome: 'refuse', spans: ['research.claim_unquoted'], note: `not in the cited quote: ${missing}` })
})

test('a date, code span and version in the quote pass', async () => {
  const quote = 'On 2026-12-02 `cf map` shipped in v11.2.'
  serve(quote)
  expect(await checked('Run `cf map` on v11.2 since 2026-12-02 [source:1].', quoted('https://a.example/doc', quote)))
    .toEqual({ outcome: 'pass', spans: [], note: '1 sentence(s) checked against 1 url(s)' })
})

test('unsourced and quote_missing refuse before claim_unquoted', async () => {
  expect(await checked(`${SINCE} It never moves.`)).toMatchObject({ spans: ['research.unsourced'] })
  fetched.mockResolvedValue(new Response('The cap is 4.'))
  expect(await checked(SINCE)).toMatchObject({ spans: ['research.quote_missing'] })
})

test('a date off its quote goes back to gather unreviewed', async () => {
  const w = researching()
  const reply = FOUND.replace('The cap is 3 [source:1].', 'The cap is 3 since 2026-12-02 [source:1].')
  for (let n = 0; n < 6 && !kindsOf(w.db, 1).some((e) => e.kind === 'check'); n += 1) await tick(w.db, w.root, seats(reply))
  expect(kindsOf(w.db, 1).at(-1)).toEqual({ kind: 'check', outcome: 'refuse' })
  expect(maybe(w.root, 1, 'refusal.md')).toContain('"2026-12-02" in "The cap is 3 since 2026-12-02 [source:1]."')
  expect(plan(w.db, 1).step).toBe(1)
  expect(ran(w)).toEqual(['researcher'])
})

const HTML = '<html><head><style>p { color: red }</style><SCRIPT type="x">var decoy = "The cap is 9."</script></head>'
  + '<body><p>Explore and contribute to open issues: <a href="x">GitHub Issues</a> &amp; more</p></body></html>'

test('check D1: a quote split by HTML tags passes', async () => {
  serve(HTML, 'text/html; charset=utf-8')
  expect(await checked('Issues are open [source:1].', quoted('https://a.example/doc', 'Explore and contribute to open issues: GitHub Issues & more')))
    .toMatchObject({ outcome: 'pass' })
})

test('check D5: a quote only in a script is quote_missing', async () => {
  serve(HTML, 'text/html')
  expect(await checked('The cap is 9 [source:1].', quoted('https://a.example/doc', 'The cap is 9.')))
    .toMatchObject({ outcome: 'refuse', spans: ['research.quote_missing'] })
})

test('check D2: a quote across a markdown link passes', async () => {
  serve('# R\n\nFile bugs on [GitHub Issues](https://x) please.')
  expect(await checked('Bugs go to issues [source:1].', quoted('https://raw.githubusercontent.com/o/r/main/README.md', 'File bugs on GitHub Issues please.')))
    .toMatchObject({ outcome: 'pass' })
})

const PDF = readFileSync(join(import.meta.dirname, 'fixtures/research-quote.pdf'))

test('check D3: a PDF quote passes via pdftotext', async () => {
  expect(PDF.toString('latin1')).not.toContain('The cap is 3')
  serve(new Uint8Array(PDF), 'application/pdf')
  expect(await checked('The cap is 3 [source:1].')).toMatchObject({ outcome: 'pass' })
})

test('check D4: an unreadable PDF is pdf_unread', async () => {
  vi.stubEnv('PATH', '')
  serve(new Uint8Array(PDF), 'application/pdf')
  expect(await checked('The cap is 3 [source:1].'))
    .toEqual({ outcome: 'refuse', spans: ['research.pdf_unread'], note: 'pdftotext could not read https://a.example/doc' })
})

test('check: no sources passes without fetching', async () => {
  expect(await checked('Nothing found.', '[]')).toMatchObject({ outcome: 'pass', note: 'no sources: nothing found' })
  expect(fetched).not.toHaveBeenCalled()
})

test('D2: an ask with no wrong-if line is refused at step 0', async () => {
  const w = researching(ASK.replace(/\*\*Would be wrong if:\*\*.*\n/, ''))
  await tick(w.db, w.root, seats(FOUND))
  expect(eventsOf(w.db, 1, 'question')).toEqual([{ actor: 'question', outcome: 'refuse', message: 'ask.md has no **Would be wrong if:** line' }])
  expect(plan(w.db, 1).step).toBe(0)
  expect(maybe(w.root, 1, 'question.json')).toBeNull()
})

const RULING = '\n## Answer from the director (2026-10-22)\n\nCount only the hosted cap.\n'

test('D2: a ruling beside an ask with no wrong-if still refuses', async () => {
  const w = researching(ASK.replace(/\*\*Would be wrong if:\*\*.*\n/, ''))
  put(w.root, 1, 'issue.md', RULING)
  await tick(w.db, w.root, seats(FOUND))
  expect(eventsOf(w.db, 1, 'question')).toEqual([{ actor: 'question', outcome: 'refuse', message: 'ask.md has no **Would be wrong if:** line' }])
  expect(plan(w.db, 1).step).toBe(0)
})

const PARENT = '## Parent ticket\n\n**Question:** parent q\n**Would be wrong if:** parent w\n**Done when:** parent d\n'

const OLDER = `# a part\n\n**What:** part q\n**Why:** y\n**When it ends:** part d\n\n${PARENT}`

const OWN = { question: 'part q', wrong_if: 'it leaves out what this part asks, or answers what its parent ticket asks', done_when: 'part d' }

const FILLED = 'question.json written, filled: '
  + '**Question:** from **What:**, **Would be wrong if:** from the fixed part sentence, **Done when:** from **When it ends:**'

test('part D1: an older part\'s question.json is its own', () => {
  const w = researching(OLDER)
  expect(question(w.root, plan(w.db, 1))).toEqual({ outcome: 'pass', spans: [], note: FILLED })
  const json = maybe(w.root, 1, 'question.json') ?? ''
  expect(JSON.parse(json)).toEqual(OWN)
  for (const parent of ['parent q', 'parent w', 'parent d']) expect(json).not.toContain(parent)
})

test('part D2: gather rewrites a stale parent question.json', async () => {
  const w = researching(OLDER)
  put(w.root, 1, 'question.json', JSON.stringify({ question: 'parent q', wrong_if: 'parent w', done_when: 'parent d' }))
  const [outcome, prompt] = await gathered(w)
  expect(outcome.note).toBe(`${FILLED}; researcher: answer.md written, sources.json written with 1 source(s)`)
  expect(JSON.parse(maybe(w.root, 1, 'question.json') ?? '')).toEqual(OWN)
  expect(prompt).toContain(`# question.json\n\n${JSON.stringify(OWN)}`)
})

const DIRECTOR = (date: string, q: string, more = '') => `\n## Answer from the director (${date})\n\n**Question:** ${q}\n${more}`

const THREE = DIRECTOR('2026-11-08', 'ruled q', '**Would be wrong if:** ruled w\n**Done when:** ruled d\n')

const BLOCK = 'from Answer from the director (2026-11-08)'

test('a part takes its lines from the director block', () => {
  const w = researching(OLDER + THREE)
  expect(question(w.root, plan(w.db, 1))).toEqual({ outcome: 'pass', spans: [], note: 'question.json written, filled: '
    + `**Question:** ${BLOCK}, **Would be wrong if:** ${BLOCK}, **Done when:** ${BLOCK}` })
  expect(JSON.parse(maybe(w.root, 1, 'question.json') ?? '')).toEqual({ question: 'ruled q', wrong_if: 'ruled w', done_when: 'ruled d' })
})

test('the last director block wins over an earlier one', () => {
  const w = researching(OLDER + DIRECTOR('2026-11-01', 'early q', '**Would be wrong if:** early w\n**Done when:** early d\n') + THREE)
  question(w.root, plan(w.db, 1))
  const json = maybe(w.root, 1, 'question.json') ?? ''
  expect(JSON.parse(json)).toEqual({ question: 'ruled q', wrong_if: 'ruled w', done_when: 'ruled d' })
  for (const early of ['early q', 'early w', 'early d']) expect(json).not.toContain(early)
})

test('a block with only a Question keeps the part fill', () => {
  const w = researching(OLDER + DIRECTOR('2026-11-08', 'ruled q') + PARENT)
  expect(question(w.root, plan(w.db, 1))).toEqual({ outcome: 'pass', spans: [], note: FILLED.replace('from **What:**', BLOCK) })
  expect(JSON.parse(maybe(w.root, 1, 'question.json') ?? '')).toEqual({ ...OWN, question: 'ruled q' })
})

test('part D3: a parent-only Question is refused, unfired', async () => {
  const w = researching(`# a part\n\n**When it ends:** part d\n\n${PARENT}`)
  const refusal = { outcome: 'refuse', spans: ['ask.md'], note: 'ask.md has no **Question:** line' }
  expect(question(w.root, plan(w.db, 1))).toEqual(refusal)
  expect((await gathered(w))[0]).toEqual(refusal)
  expect(ran(w)).toEqual([])
})

test('D3: an unquoted source is refused at gather', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), seats(source(''))))
    .toMatchObject({ outcome: 'refuse', spans: ['researcher.unquoted'] })
  expect(maybe(w.root, 1, 'answer.md')).toBeNull()
})

const RULE = '## What\n\nPick by the seven-part selection rule: newest first.\n'

const gathered = async (w: World, reply = FOUND): Promise<[Awaited<ReturnType<typeof gather>>, string]> => {
  let prompt = ''
  const outcome = await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), stub(reply, 0, reply, (packet) => { prompt = packet.prompt }))
  return [outcome, prompt]
}

test('gather D1: the prompt holds the whole ask and question.json', async () => {
  const w = researching(`${ASK}\n${RULE}`)
  question(w.root, plan(w.db, 1))
  const [, prompt] = await gathered(w)
  expect(prompt).toContain('Pick by the seven-part selection rule: newest first.')
  expect(prompt).toContain(maybe(w.root, 1, 'question.json'))
})

test('gather D2: with no ask.md the prompt holds issue.md', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  drop(w.root, 1, 'ask.md')
  put(w.root, 1, 'issue.md', `${ASK}\n${RULE}`)
  const [, prompt] = await gathered(w)
  expect(prompt).toContain('Pick by the seven-part selection rule: newest first.')
})

test('gather D5: the prompt holds an issue.md ruling after the ask', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  put(w.root, 1, 'issue.md', RULING)
  const [, prompt] = await gathered(w)
  const ask = prompt.slice(prompt.indexOf('# Ask'), prompt.indexOf('# question.json'))
  expect(ask.indexOf('Count only the hosted cap.')).toBeGreaterThan(ask.indexOf('**Question:** what is the cap?'))
  expect(ask.indexOf('**Question:**')).toBeGreaterThan(-1)
})

test('gather D3: a resumed plan gets the ask, step 0 unrun', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  put(w.root, 1, 'ask.md', `${ASK}\n${RULE}`)
  const [outcome, prompt] = await gathered(w)
  expect(outcome).toMatchObject({ outcome: 'pass' })
  expect(prompt).toContain('Pick by the seven-part selection rule: newest first.')
})

test('gather D4: a reply with no fence is refused', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  const [outcome] = await gathered(w, 'The cap is 3.')
  expect(outcome).toMatchObject({ outcome: 'refuse', spans: ['researcher.fence'] })
  expect(maybe(w.root, 1, 'answer.md')).toBeNull()
})

test('gather D4: a refused reply keeps the last answer', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  put(w.root, 1, 'answer.md', 'The cap was 2 [source:1].')
  put(w.root, 1, 'sources.json', SOURCES)
  expect((await gathered(w, 'The cap is 3.'))[0]).toMatchObject({ outcome: 'refuse', spans: ['researcher.fence'] })
  expect(maybe(w.root, 1, 'answer.md')).toBe('The cap was 2 [source:1].')
  expect(maybe(w.root, 1, 'sources.json')).toBe(SOURCES)
  expect((await gathered(w))[1]).toContain('# Your last answer — repair what the ask and the refusal name, keep the rest\n\nThe cap was 2 [source:1].')
})

const draftOf = (w: World): string => {
  mkdirSync(join(srcDir(w.root, 1), '.cf'), { recursive: true })
  return join(srcDir(w.root, 1), '.cf/draft.md')
}

const drafting = (w: World, reply: string, draft: string): ReturnType<typeof gather> =>
  gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), stub(reply, 0, reply, () => { writeFileSync(draftOf(w), draft) }))

test('draft D1: a fenceless reply hands in the checked draft', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  expect(await drafting(w, 'Draft passes.', FOUND)).toMatchObject({ outcome: 'pass', note: expect.stringContaining('from .cf/draft.md') as unknown })
  expect(maybe(w.root, 1, 'answer.md')).toBe(`The cap is 3 [source:1].${SECTIONS}`)
  expect(maybe(w.root, 1, 'sources.json')).toBe(SOURCES)
})

test('draft D3: a draft from before the fire is not handed in', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  writeFileSync(draftOf(w), FOUND)
  expect((await gathered(w, 'Draft passes.'))[0]).toMatchObject({ outcome: 'refuse', spans: ['researcher.fence'] })
  expect(maybe(w.root, 1, 'answer.md')).toBeNull()
})

test('draft D4: a fenced reply wins over the draft', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  expect((await drafting(w, FOUND, source(''))).note).toBe('researcher: answer.md written, sources.json written with 1 source(s)')
})

test('D4: two fence faults go round, one twice stops', async () => {
  const w = researching()
  await tick(w.db, w.root, seats(FOUND))
  await tick(w.db, w.root, seats('The cap is 3.'))
  const unclaimed = FOUND.replace('    claim: The cap is 3\n', '')
  await tick(w.db, w.root, seats(unclaimed))
  expect(maybe(w.root, 1, 'refusal.md')).not.toContain('# Stopped')
  expect(plan(w.db, 1).state).not.toBe('blocked_on_ceo')
  await tick(w.db, w.root, seats(unclaimed))
  expect(maybe(w.root, 1, 'refusal.md')).toContain(`# Stopped\n\n${WHY.repeat}.`)
})

test('gather D2: a ``` wrapped fence passes, answer.md unwrapped', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  const [outcome] = await gathered(w, `${FOUND.replace('\n---\nsources:', '\n```yaml\n---\nsources:')}\`\`\`\n`)
  expect(outcome).toMatchObject({ outcome: 'pass' })
  expect(maybe(w.root, 1, 'answer.md')).toBe(`The cap is 3 [source:1].${SECTIONS}`)
})

test('gather D6: the prompt carries refusal.md when present', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  expect((await gathered(w))[1]).not.toContain('# Refused')
  put(w.root, 1, 'refusal.md', 'step 1 gather refused: line 5')
  expect((await gathered(w))[1]).toContain('# Refused — fix what this names\n\nstep 1 gather refused: line 5')
})

test('gather D6: the researcher checks its draft, never idled', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), stub(FOUND, 0, FOUND, (packet) => { seen.push(packet) }))
  expect(seen[0]?.prompt).toContain('cf research check .cf/draft.md')
  expect(seen[0]?.idle).toBe(Number.POSITIVE_INFINITY)
})

test('gather D1: the prompt carries the last answer and sources', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  put(w.root, 1, 'issue.md', RULING)
  const first = (await gathered(w))[1]
  expect(first).not.toContain('# Your last answer')
  expect(first).not.toContain('# Ruling —')
  expect(first.slice(0, first.indexOf('# question.json'))).toContain('Count only the hosted cap.')
  drop(w.root, 1, 'issue.md')
  put(w.root, 1, 'answer.md', ANSWER)
  put(w.root, 1, 'sources.json', SOURCES)
  expect(maybe(w.root, 1, 'refusal.md')).toBeNull()
  const last = `# Your last answer — repair what the ask and the refusal name, keep the rest\n\n${ANSWER}\n\n# Its sources, [source:n] counting from 1\n\n${SOURCES}`
  const unruled = (await gathered(w))[1]
  expect(unruled).toContain(last)
  expect(unruled).not.toContain('# Ruling —')
  put(w.root, 1, 'refusal.md', 'step 3 review refused')
  const prompt = (await gathered(w))[1]
  expect(prompt.indexOf(last)).toBeGreaterThan(prompt.indexOf('# Refused — fix what this names\n\nstep 3 review refused'))
})

test('gather: the newest ruling sits right before the last answer', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  put(w.root, 1, 'issue.md', `\n## Answer from the director (2026-10-20)\n\nCount every cap.\n${RULING}`)
  put(w.root, 1, 'answer.md', ANSWER)
  put(w.root, 1, 'sources.json', SOURCES)
  const [head, last] = ['# Ruling — apply this to your last answer', '# Your last answer — repair what the ask and the refusal name, keep the rest']
  const prompt = (await gathered(w))[1]
  expect(prompt).toContain(`${head}\n\n${RULING.trim()}\n\n${last}`)
  expect(prompt.slice(prompt.indexOf(head))).not.toContain('Count every cap.')
  expect(prompt.slice(0, prompt.indexOf('# question.json'))).toContain('Count every cap.')
  put(w.root, 1, 'rulings.md', 'files: a.ts\n\n**Ruling 2**\n\nKeep the cap line.\n')
  expect((await gathered(w))[1]).toContain(`${head}\n\n**Ruling 2**\n\nKeep the cap line.\n\n${RULING.trim()}\n\n${last}`)
})

test('D4: a senior_review refuse sends the plan back to gather', async () => {
  const w = researching()
  for (let n = 0; n < 4; n += 1) await tick(w.db, w.root, seats(FOUND, REFUSE))
  expect(eventsOf(w.db, 1, 'review')).toMatchObject([{ actor: 'senior_review', outcome: 'refuse' }])
  expect(plan(w.db, 1).step).toBe(1)
})

test('review D1/D2: the review packet names the closing sections', async () => {
  const w = researching()
  const packets: Packet[] = []
  const provider = seats(FOUND)
  const seen: Provider = { ...provider, fire: (packet) => { packets.push(packet); return provider.fire(packet) } }
  for (let n = 0; n < 6 && plan(w.db, 1).state !== 'done'; n += 1) await tick(w.db, w.root, seen)
  const packet = packets.find((p) => p.prompt.includes('You judge a research answer'))
  const review = (packet?.prompt ?? '').replace(/\s+/g, ' ')
  expect(review).toContain('`answer.md` always ends with `## Would be wrong if` and then `## Still unknown`, whatever `done_when` lists.')
  expect(review).toContain('Sentences under `### Not found`, `## Not found`, `## Method` and `## Still unknown` carry no `[source:n]`.')
  expect(review).toContain('When `# Diff` ends with `# Output`, the job wrote its files in that folder. Open them, check each against the quotes in '
    + '`sources.json`, and quote at least one line from a file you opened.')
  expect(review).not.toContain('# Output ')
  expect(packet?.reads).toBeUndefined()
  expect(packet?.tools).toEqual(['Read'])
  expect(packet?.steps).toBe(CAP_MAX)
})

test('review: Output is the one read path, never written', async () => {
  const out = join(home(), 'cf_work/x')
  const w = researching(`${ASK}**Output:** ~/cf_work/x/\n`)
  headed(w)
  const seen: Packet[] = []
  const review = (): Packet | undefined => seen.find((p) => p.prompt.includes('You judge a research answer'))
  for (let n = 0; n < 6 && review() === undefined; n += 1) await tick(w.db, w.root, measuring(FOUND, (p) => seen.push(p)))
  const packet = review()
  expect(packet?.reads).toEqual([out])
  expect(packet?.tools).toEqual(expect.arrayContaining(['Glob', 'Grep']))
  expect(packet?.prompt).toContain(`# Output\n\n${out}`)
  expect(packet?.refuse(join(out, 'a.md'))).not.toBeNull()
  expect(packet?.steps).toBe(CAP_MAX)
})

test('a review stopped at max_turns refuses with that span', async () => {
  const { w } = reviewed()
  const provider = seats(FOUND)
  const stopped: Provider = { ...provider, fire: async (packet) => ({ ...await provider.fire(packet), ended: 'stopped', exit: 1, stop_reason: 'max_turns' }) }
  expect(await answered(w.db, w.root, plan(w.db, 1), mapOf('research').at(3), stopped)).toMatchObject({ outcome: 'refuse', spans: ['max_turns'] })
})

test("review: reads the plan's own measure folder", async () => {
  const measure = join(home(), 'cf_work/measure/1')
  mkdirSync(join(measure, 'job5'), { recursive: true })
  writeFileSync(join(measure, 'job5/job.log'), 'ok\n')
  const w = researching()
  const packets: Packet[] = []
  const provider = seats(FOUND)
  const seen: Provider = { ...provider, fire: (packet) => { packets.push(packet); return provider.fire(packet) } }
  for (let n = 0; n < 6 && plan(w.db, 1).state !== 'done'; n += 1) await tick(w.db, w.root, seen)
  const packet = packets.find((p) => p.prompt.includes('You judge a research answer'))
  expect(packet?.reads).toContain(measure)
  expect(packet?.tools).toEqual(expect.arrayContaining(['Glob', 'Grep']))
  expect(readOutside(packet?.cwd ?? '', 'Read', { file_path: join(measure, 'job5/job.log') }, packet?.reads)).toBeNull()
})

const ANSWER = `The cap is 3 [source:1].${SECTIONS}`

const ORIGIN = 'https://github.com/caliperforge/cf/issues/7'

/** A plan past review with `answer` as its answer.md; a close logs its comment. */
const reviewed = (answer = ANSWER): { w: World; log: string[]; wire: Wire } => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  put(w.root, 1, 'sources.json', SOURCES)
  put(w.root, 1, 'answer.md', answer)
  const log: string[] = []
  return { w, log, wire: { ...watched(log, w.root, 1), close: (repo, no, sha, comment) => void log.push(`close ${repo}#${String(no)} ${sha}${comment ?? ''}`) } }
}

const findings = (w: World): string => join(get(w.db, 'science.dir'), 'findings')

const named = `${new Date().toISOString().slice(0, 10)}_the-cap.md`

test('record D1: one finding in five sections, one proof row', () => {
  const { w, wire } = reviewed(`${'word '.repeat(200)}${ANSWER}`)
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'pass' })
  expect(readdirSync(findings(w))).toEqual([named])
  expect(readFileSync(join(findings(w), named), 'utf8').match(/^## .*$/gm))
    .toEqual(['## Question', '## Answer', '## Would be wrong if', '## Sources', '## Still unknown'])
  expect(posts(w.db)).toMatchObject([{ id: 1, kind: 'note', dest: 'site', status: 'proof', title: 'The cap', dek: 'what is the cap?' }])
  expect(posts(w.db)[0]?.body.split(' ')).toHaveLength(150)
})

test('record D2: a second run adds no file, row or close', () => {
  const { w, log, wire } = reviewed()
  const origined = { ...plan(w.db, 1), origin: ORIGIN }
  record(w.db, w.root, origined, wire)
  expect(record(w.db, w.root, origined, wire)).toEqual({ outcome: 'pass', spans: [], note: 'already recorded' })
  expect(readdirSync(findings(w))).toHaveLength(1)
  expect(posts(w.db)).toHaveLength(1)
  expect(log).toHaveLength(1)
})

test('record D3: a failed write throws, no row, then records', () => {
  const { w, wire } = reviewed()
  writeFileSync(findings(w), '')
  expect(() => record(w.db, w.root, plan(w.db, 1), wire)).toThrow()
  expect(posts(w.db)).toEqual([])
  rmSync(findings(w))
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'pass' })
  expect(posts(w.db)).toHaveLength(1)
})

test.each(['## Would be wrong if', '## Still unknown'])('record D3: no %s section is refused', (heading) => {
  const { w, wire } = reviewed(ANSWER.replace(heading, ''))
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toEqual({ outcome: 'refuse', spans: ['answer.md'], note: `answer.md has no ${heading} section` })
  expect(existsSync(findings(w))).toBe(false)
  expect(posts(w.db)).toEqual([])
})

test.each(['', '/nowhere/science'])('record D4: science.dir "%s" is refused', (dir) => {
  const { w, wire } = reviewed()
  set(w.db, 'science.dir', dir, 'ceo', '2026-10-05')
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'refuse', spans: ['science.dir'] })
  expect(existsSync(dir)).toBe(false)
  expect(posts(w.db)).toEqual([])
})

test('record D5: an origin closes once, naming the finding', () => {
  const { w, log, wire } = reviewed()
  record(w.db, w.root, { ...plan(w.db, 1), origin: ORIGIN }, wire)
  expect(log).toEqual([`close caliperforge/cf#7 Finding: ${join(findings(w), named)}`])
})

test('record D5: a plan with no origin closes nothing', () => {
  const { w, log, wire } = reviewed()
  record(w.db, w.root, plan(w.db, 1), wire)
  expect(log).toEqual([])
})

test('record D6: a ruling-only issue.md takes the ask.md title', () => {
  const { w, wire } = reviewed()
  put(w.root, 1, 'issue.md', RULING)
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'pass' })
  expect(readdirSync(findings(w))).toEqual([named])
  expect(posts(w.db)[0]?.title).toBe('The cap')
})

test('record D6: no # in ask.md or a ruling issue.md refuses', () => {
  const { w, wire } = reviewed()
  put(w.root, 1, 'ask.md', ASK.replace('# The cap\n', ''))
  put(w.root, 1, 'issue.md', RULING)
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toEqual({ outcome: 'refuse', spans: ['ask.md'], note: 'ask.md has no # title' })
  expect(existsSync(findings(w))).toBe(false)
  expect(posts(w.db)).toEqual([])
})

test('record D6: a titled issue.md names the finding', () => {
  const { w, wire } = reviewed()
  put(w.root, 1, 'issue.md', '# Other\n')
  record(w.db, w.root, plan(w.db, 1), wire)
  expect(readdirSync(findings(w))).toEqual([named.replace('the-cap', 'other')])
})

test('check D6: an unsourced Still unknown sentence passes', async () => {
  expect(await checked(ANSWER)).toMatchObject({ outcome: 'pass' })
})

const RULES = '1. Severity High or Medium.\n2. Newest first.\n'

test('check D1: a table header and separator are not claims', async () => {
  expect(await checked('| Cap | Value |\n| :--- | ---: |\n\nThe cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
})

test('check D2: rule lines quoted from the ask are not claims', async () => {
  expect(await checked(`${RULES}\n3. The cap is 3 [source:1].`, SOURCES, `${ASK}\n${RULES}`))
    .toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
  expect(await checked(`${RULES}\nIt never moves.`, SOURCES, `${ASK}\n${RULES}`))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
})

test('check D3/D4: a data row and an ask near-copy are unsourced', async () => {
  expect(await checked('| Rule | Seen |\n|---|---|\n| 1 | yes |\n1. Severity High or Low.', SOURCES, `${ASK}\n${RULES}`))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "| 1 | yes |", "Severity High or Low."' })
})

test('label D1: label sentences are not claims', async () => {
  expect(await checked('How I applied it:\n\n**Rows that may need your decision:**\n\nThe cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
})

const METHOD = 'The cap is 3 [source:1].\n\n## Method\n\nI went through the sources newest first.'

test('label D2: a Method body passes, the next section is checked', async () => {
  expect(await checked(`${METHOD}${SECTIONS}`)).toMatchObject({ outcome: 'pass' })
  expect(await checked(`${METHOD}\n\n## Would be wrong if\n\nIt never moves.`))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
})

test('label D3: a label with text after its colon is a claim', async () => {
  expect(await checked('The cap is 3 [source:1].\n\n**Row 6:** the report gives no fix commit.'))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "**Row 6:** the report gives no fix commit."' })
})

test('label D4: a lone bold line is a claim, a sub-heading is not', async () => {
  expect(await checked('**Pashov Audit Group**\n\nThe cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "**Pashov Audit Group**"' })
  expect(await checked('### Pashov Audit Group\n\nThe cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
  expect(await checked('**Pashov Audit Group:**\n\nThe cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
})

const TABLE = readFileSync(join(import.meta.dirname, 'fixtures/research-table-answer.md'), 'utf8')

const FIXES = '# Fix commits\n\n**Question:** which commit fixed each advisory?\n**Would be wrong if:** a fix was reverted\n**Done when:** each advisory names its fix\n'

const LISTED = [...[...Array(8).keys()].map((i) => ({ url: `https://github.com/example/lib/commit/${String(i + 1).repeat(7)}`, quote: `Fixes advisory ${String(i + 1)}.` })),
  { url: 'https://a.example/reverts', quote: 'No fix was reverted.' }]

const PAGE = LISTED.map((s) => s.quote).join('\n')

test('table D1: an 1186-shaped answer passes', async () => {
  fetched.mockImplementation(() => Promise.resolve(new Response(PAGE)))
  expect(await checked(TABLE, JSON.stringify(LISTED), FIXES)).toEqual({ outcome: 'pass', spans: [], note: '9 sentence(s) checked against 9 url(s)' })
})

test('table D2: an uncited line outside the table is refused', async () => {
  expect(await checked(TABLE.replace('\n\n## How', '\n\nEvery fix landed within a week.\n\n## How'), JSON.stringify(LISTED), FIXES))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "Every fix landed within a week."' })
})

test('table D3: a row linking an unlisted url is unsourced', async () => {
  expect(await checked('| Cap | Where |\n|---|---|\n| 3 | [doc](https://b.example/doc) |'))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "| 3 | [doc](https://b.example/doc) |"' })
})

test('table D4: a row cited by its link is fetched', async () => {
  fetched.mockResolvedValue(new Response('The cap is 4.'))
  expect(await checked('| Cap | Where |\n|---|---|\n| 3 | https://a.example/doc |')).toMatchObject({ outcome: 'refuse',
    spans: ['research.quote_missing'], note: 'quote not on the page for "| 3 | https://a.example/doc |" (https://a.example/doc)' })
})

test('table D5: a Not found body passes, the next is checked', async () => {
  const found = 'The cap is 3 [source:1].\n\n### Not found\n\nNo page names a floor.'
  expect(await checked(found)).toMatchObject({ outcome: 'pass' })
  expect(await checked(`${found}\n\n## Why\n\nIt never moves.`))
    .toMatchObject({ outcome: 'refuse', spans: ['research.unsourced'], note: 'no source for "It never moves."' })
})

test('table D6: the ask quoted in markup is not a claim', async () => {
  expect(await checked('> "what is the cap?"\n\nThe cap is 3 [source:1].'))
    .toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
})

const PROMPTED = '**23 Sep:** The cap is 3 [source:1].\n\n## Not found\n\nNo page names a floor.\n\n## Would be wrong if\n\n### Not found\n\n' +
  'No source says whether another cap exists.\n\n## Still unknown\n\nWhen the cap last moved.'

test('prompt D3: an answer laid out as the prompt says is recorded', async () => {
  serve('On 23 Sep the cap is 3.')
  expect(await checked(PROMPTED, quoted('https://a.example/doc', '23 Sep the cap is 3.'))).toMatchObject({ outcome: 'pass', note: '1 sentence(s) checked against 1 url(s)' })
  const { w, wire } = reviewed(PROMPTED)
  expect(record(w.db, w.root, plan(w.db, 1), wire)).toMatchObject({ outcome: 'pass' })
  expect(readFileSync(join(findings(w), named), 'utf8'))
    .toContain('## Would be wrong if\n\na page names another cap\n\n### Not found\n\nNo source says whether another cap exists.\n\n## Sources')
})

test.each(['**23 Sep:** solidity-auditor v4 was merged and released.', 'Next cohort date: not found.'])('prompt D4: %s is unsourced', async (line) => {
  expect(await checked(PROMPTED.replace('\n\n## Not found', `\n\n${line}\n\n## Not found`)))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: `no source for "${line}"` })
})

const MEASURE = `${ASK}**Measure:** time the cold start\n`

const RUN = 'uv run bench.py'

const bashed = (command: string, text: string): string => [
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] } },
].map((line) => `${JSON.stringify(line)}\n`).join('')

const TRANSCRIPT = bashed(RUN, 'cold start:\n  41 ms')

const entry = (commit: string, quote = 'cold start: 41 ms'): string =>
  `  - run:\n      command: ${RUN}\n      commit: ${commit}\n      quote: ${quote}\n      claim: Cold start is 41 ms\n`

const LINKED = '  - url: https://a.example/doc\n    fetched_at: 2026-10-04T10:00:00Z\n    quote: The cap is 3.\n    claim: The cap is 3\n'

const fence = (...entries: string[]): string => `Cold start is 41 ms [source:1].${SECTIONS}\n\n---\nsources:\n${entries.join('')}---\n`

/** The measurer or fetcher answers `reply` and leaves `transcript` behind; every other seat answers `others`. */
const measuring = (reply: string, seen: (packet: Packet) => void, transcript = TRANSCRIPT, others = PASS): Provider => ({
  name: 'claude-agent-sdk',
  fire: async (packet) => {
    seen(packet)
    const measurer = /# (?:measurer|fetcher)\n/.test(packet.prompt)
    const text = measurer ? reply : others
    const fired = await stub(text, 0, text).fire(packet)
    if (measurer) writeFileSync(packet.transcript, transcript)
    return fired
  },
})

const commit = (src: string, message: string): void => {
  git(src, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message])
}

const headed = (w: World): string => {
  const src = srcDir(w.root, 1)
  git(src, ['init', '-q'])
  commit(src, 'base')
  return headSha(src)
}

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', dir)
  return dir
}

test('measure D1: a Measure line fires measurer with HEAD', async () => {
  const dir = home()
  const w = researching(MEASURE)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => seen.push(p))))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  const [packet] = seen
  expect(packet?.prompt).toContain(`# HEAD\n\n${head}`)
  expect(packet?.prompt).toContain('# Before you hand in\n\nWrite the answer and its closing fence to `.cf/measure/draft.md`')
  expect(packet?.idle).toBeUndefined()
  expect(packet?.cwd).toBe(srcDir(w.root, 1))
  expect(packet?.env).toEqual({ TMPDIR: join(srcDir(w.root, 1), '.cf/measure/1/tmp') })
  expect(existsSync(join(srcDir(w.root, 1), '.cf/measure/1/tmp'))).toBe(true)
  expect(existsSync(join(dir, 'cf_work/measure/1'))).toBe(false)
  expect(ran(w)).toEqual(['measurer'])
  expect(JSON.parse(maybe(w.root, 1, 'runs.json') ?? '')).toEqual([{ command: RUN, output: 'cold start:\n  41 ms' }])
  expect(existsSync(join(srcDir(w.root, 1), '.cf/measure/suite'))).toBe(false)
})

test('a measurer carries the credential pointers the ask names', async () => {
  home()
  const file = join(mkdtempSync(join(tmpdir(), 'cf-env-')), 'env')
  const pointers = { AWS_PROFILE: 'cf-pq-spike', GOOGLE_APPLICATION_CREDENTIALS: '/keys/gcp.json', SIGNER_KEY_ARN: 'arn:aws:kms:x', SIGNER_KEY_VERSION: '3' }
  writeFileSync(file, Object.entries({ ...pointers, AWS_SECRET_ACCESS_KEY: 'secret', MAIL_IMAP_PASSWORD: 'pw' }).map(([k, v]) => `${k}=${v}\n`).join(''))
  chmodSync(file, 0o600)
  vi.stubEnv('CF_ENV_FILE', file)
  const named = [...Object.keys(pointers), 'AWS_SECRET_ACCESS_KEY', 'MAIL_IMAP_PASSWORD', 'OTHER_KEY_ARN']
  for (const key of named) vi.stubEnv(key, '')
  const w = researching(`${MEASURE}**Keys:** ${named.map((k) => `\`${k}\``).join(', ')}\n`)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => seen.push(p)))
  expect(seen[0]?.env).toEqual({ ...pointers, TMPDIR: join(srcDir(w.root, 1), '.cf/measure/1/tmp') })
})

test('a measurer runs npm ci first only where a lockfile sits bare', async () => {
  home()
  for (const locked of [true, false]) {
    const w = researching(MEASURE)
    const head = headed(w)
    if (locked) writeFileSync(join(srcDir(w.root, 1), 'package-lock.json'), '{}')
    question(w.root, plan(w.db, 1))
    const order: string[] = []
    const run = (args: string[], cwd: string): { ok: true; output: string } => {
      order.push(`${args.join(' ')} ${cwd}`)
      return { ok: true, output: '' }
    }
    await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), () => order.push('fire')), undefined, run)
    expect(order).toEqual([...locked ? [`ci --include=dev ${srcDir(w.root, 1)}`] : [], 'fire'])
  }
})

test('a measurer whose npm ci fails is refused unfired', async () => {
  home()
  const w = researching(MEASURE)
  const head = headed(w)
  writeFileSync(join(srcDir(w.root, 1), 'package-lock.json'), '{}')
  question(w.root, plan(w.db, 1))
  const run = (): { ok: false; code: string; output: string } => ({ ok: false, code: '1', output: 'npm error missing tsx' })
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), () => undefined), undefined, run))
    .toEqual({ outcome: 'refuse', spans: ['measure.install'], note: 'npm ci exited 1: npm error missing tsx' })
  expect(ran(w)).toEqual([])
})

test('a measurer draft is judged against its live run', async () => {
  const w = researching(MEASURE)
  const head = headed(w)
  writeFileSync(pending(planDir(w.root, 1), 'step-1'), TRANSCRIPT)
  expect(await drafted(w.db, w.root, plan(w.db, 1), fence(entry(head)))).toMatchObject({ outcome: 'pass' })
  const line = "I couldn't post this on the parent issue."
  expect(await drafted(w.db, w.root, plan(w.db, 1), fence(entry(head)).replace('[source:1].', `[source:1]. ${line}`)))
    .toEqual({ outcome: 'refuse', spans: ['research.unsourced'], note: `no source for "${line}"` })
  expect(ran(w)).toEqual([])
})

test('the measurer is told the tokens left under the ceiling', async () => {
  home()
  const w = researching(MEASURE)
  const head = headed(w)
  set(w.db, 'plan.token_ceiling', '1000', 'ceo', '2026-12-03')
  addRule(w.db, { id: 'typescript_specialist', kind: 'card', path: 'rules/roster/typescript_specialist.yaml', content_hash: 'a'.repeat(64), loaded_at: '2026-12-03' })
  runAt(w.db, 1, 2, 'typescript_specialist', new Date().toISOString())
  w.db.exec('UPDATE runs SET input_tokens = 300, output_tokens = 100')
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => seen.push(p)))
  expect(seen[0]?.prompt).toContain('# Ceiling\n\n600')
  const asked = researching()
  set(asked.db, 'plan.token_ceiling', '1000', 'ceo', '2026-12-03')
  const plain: Packet[] = []
  await gather(asked.db, asked.root, plan(asked.db, 1), mapOf('research').at(1),
    { name: 'claude-agent-sdk', fire: (p) => { plain.push(p); return seats(FOUND).fire(p) } })
  expect(plain[0]?.prompt).not.toContain('# Ceiling')
})

const unmeasured = (packet: Packet): void => {
  for (const tool of ['Bash(uv run:*)', 'Bash(forge:*)', 'Bash(medusa:*)', 'Bash(go run:*)', 'Bash(cargo build:*)', 'Bash(./gradlew installDist:*)',
    'Bash(modal run:*)', 'Bash(node tools/cleanup-scan/run.ts:*)', 'Bash(node tools/lasair/run.ts:*)', 'Bash(time:*)', 'Bash(node --import tsx:*)']) expect(packet.tools).not.toContain(tool)
  expect(packet.tools).toContain('Bash(cat:*)')
  const call = (tool_name: string, tool_input: object) => gate(packet, { hook_event_name: 'PreToolUse', tool_name, tool_input } as never)
  for (const command of ['uv run bench.py', 'go run ./cmd/x', 'time go run ./cmd/x']) expect(call('Bash', { command })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('ruling:seat.tools') as string } })
  expect(call('Bash', { command: 'gh api repos/caliperforge/caliperforge/actions/runs/1/jobs' })).toEqual({ continue: true })
  expect(call('Read', { file_path: '.cf/measure/1/runs.json' })).toEqual({ continue: true })
}

test('a measurer on our checkout gets a read-only copy of cf.db', async () => {
  home()
  const w = researching(MEASURE)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  const gathered = (transcript = TRANSCRIPT) =>
    gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => seen.push(p), transcript))
  expect(await gathered()).toMatchObject({ outcome: 'pass' })
  const copy = join(srcDir(w.root, 1), '.cf/measure/1/cf.db')
  expect(seen[0]?.prompt).toContain('# cf.db\n\n.cf/measure/1/cf.db')
  expect(seen[0]?.tools).toContain('Bash(uv run:*)')
  expect(planById(reader(copy), 1).template).toBe('research')
  expect(reader(copy).pragma('journal_mode', { simple: true })).toBe('delete')
  expect(statSync(copy).mode & 0o222).toBe(0)
  expect(seen[0]?.prompt).not.toContain('\n# Measured\n')
  const { ino, mtimeMs } = statSync(copy)
  const saved = maybe(w.root, 1, 'runs.json') ?? ''
  set(w.db, 'plan.token_ceiling', '1000', 'ceo', '2026-12-03')
  const left = join(srcDir(w.root, 1), '.cf/measure/1/tmp/left.log')
  writeFileSync(left, 'x')
  expect(await gathered('')).toMatchObject({ outcome: 'pass' })
  expect(statSync(copy)).toMatchObject({ ino, mtimeMs })
  expect(get(reader(copy), 'plan.token_ceiling')).not.toBe('1000')
  expect(seen[1]?.prompt).toContain(`# Measured\n\n${saved}`)
  expect(existsSync(left)).toBe(false)
  expect(seen[1]?.refuse('v2/PROPOSAL_2026-12-03_cleanup-scan.md')).toMatchObject({ origin_ref: 'seat.write_paths' })
  seen.slice(1, 2).forEach(unmeasured)
  expect(maybe(w.root, 1, 'runs.json')).toBe(saved)
  commit(srcDir(w.root, 1), 'next')
  await gathered()
  expect(get(reader(copy), 'plan.token_ceiling')).toBe('1000')
  expect(seen[2]?.prompt).not.toContain('\n# Measured\n')
  expect(seen[2]?.tools).toContain('Bash(uv run:*)')
})

test('a measurer remakes its copy and drops saved output on change', async () => {
  home()
  const w = researching(`${ASK}**Measure:** time the cold start in \`data/cold.csv\`\n`)
  const head = headed(w)
  const src = srcDir(w.root, 1)
  mkdirSync(join(src, 'data'))
  writeFileSync(join(src, 'data/cold.csv'), '41')
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  const runsAt: (string | null)[] = []
  const gathered = (transcript = TRANSCRIPT) => gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1),
    measuring(fence(entry(head)), (p) => { seen.push(p); runsAt.push(maybe(w.root, 1, 'runs.json')) }, transcript))
  const copy = join(src, '.cf/measure/1/cf.db')
  await gathered()
  rmSync(copy)
  await gathered()
  expect(existsSync(copy)).toBe(true)
  expect(seen[1]?.prompt).not.toContain('\n# Measured\n')
  await gathered(bashed(RUN, 'cold start:\n  40 ms'))
  expect(seen[2]?.prompt).toContain('\n# Measured\n')
  expect(JSON.parse(maybe(w.root, 1, 'runs.json') ?? '')).toEqual([{ command: RUN, output: 'cold start:\n  41 ms' }, { command: RUN, output: 'cold start:\n  40 ms' }])
  const { ino, mtimeMs } = statSync(copy)
  writeFileSync(join(src, 'data/cold.csv'), '40')
  await gathered()
  expect(statSync(copy)).toMatchObject({ ino, mtimeMs })
  expect(seen[3]?.prompt).not.toContain('\n# Measured\n')
  expect(runsAt[3]).toBeNull()
  await gathered()
  expect(seen[4]?.prompt).toContain('\n# Measured\n')
  expect(seen[4]?.prompt).not.toContain('40 ms')
})

const RIGGED = `${ASK}**Measure:** time the cold start of caliperforge/fuzz-rig\n`

const LOCK = { name: 'fuzz-rig', version: '0.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'fuzz-rig', version: '0.0.0' } } }

/** `remotes/caliperforge/fuzz-rig` on `main`, with a lockfile when `locked`; its sha. */
const fuzzRig = (w: World, locked = true): string => {
  const dir = join(w.root, 'remotes/caliperforge/fuzz-rig')
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fuzz-rig', version: '0.0.0' }))
  if (locked) writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(LOCK))
  git(dir, ['add', '.'])
  return committed(dir)
}

test('fuzz-rig: the measurer runs in a fresh clone of main', async () => {
  const clone = join(home(), 'cf_work/measure/1')
  const w = researching(RIGGED)
  const sha = fuzzRig(w)
  headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(sha)), (p) => seen.push(p))))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  const [packet] = seen
  expect(packet?.cwd).toBe(clone)
  expect(packet?.offline).toBeUndefined()
  expect(packet?.env).toBeUndefined()
  expect(headSha(clone)).toBe(sha)
  expect(packet?.prompt).toContain(`# HEAD\n\n${sha}`)
  expect(packet?.prompt).not.toContain('# cf.db\n\n')
  expect(packet?.prompt).not.toContain('# Before you hand in\n\n')
  expect(packet?.refuse('src/x.ts')).toBeNull()
  for (const path of [join(srcDir(w.root, 1), 'x.ts'), join(clone, '../2/x.ts')]) expect(packet?.refuse(path)).toMatchObject({ origin_ref: 'seat.write_paths' })
  expect(await check(w.db, w.root, plan(w.db, 1))).toMatchObject({ outcome: 'pass' })
})

test('fuzz-rig: an ask filed on fuzz-rig runs in its clone', async () => {
  const clone = join(home(), 'cf_work/measure/1')
  const w = researching(MEASURE, null, 'https://github.com/caliperforge/fuzz-rig/issues/117')
  const sha = fuzzRig(w)
  headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(sha)), (p) => seen.push(p))))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  const [packet] = seen
  expect(packet?.cwd).toBe(clone)
  expect(packet?.prompt).toContain(`# HEAD\n\n${sha}`)
  expect(packet?.refuse(join(srcDir(w.root, 1), 'x.ts'))).toMatchObject({ origin_ref: 'seat.write_paths' })
})

test('fuzz-rig: a clone npm ci cannot install is refused', async () => {
  const clone = join(home(), 'cf_work/measure/1')
  const w = researching(RIGGED)
  fuzzRig(w, false)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry('x')), () => undefined)))
    .toEqual({ outcome: 'refuse', spans: ['measure.clone'], note: `fuzz-rig clone at ${clone}: npm ci exited 1` })
  expect(ran(w)).toEqual([])
})

const PWD = '**Run:** pwd -P\n'

test('fuzz-rig: a long job runs in its clone, kept on re-gather', async () => {
  const dir = home()
  const clone = join(dir, 'cf_work/measure/1')
  const w = researching(RIGGED)
  const sha = fuzzRig(w)
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(`${PWD}**Output:** ~/cf_work/measure/1/job5/\n`, () => undefined, '')))
    .toMatchObject({ outcome: 'pass', held: true })
  expect(JSON.parse(maybe(w.root, 1, 'job.json') ?? '')).toMatchObject({ out: join(dir, 'cf_work/out-1') })
  const log = join(dir, 'cf_work/out-1/job.log')
  await vi.waitFor(() => { expect(existsSync(join(dir, 'cf_work/out-1/job.exit'))).toBe(true) })
  expect(readFileSync(log, 'utf8')).toBe(`${realpathSync(clone)}\n`)
  longJobs(w.db, w.root, new Date())
  const cites = `  - run:\n      command: pwd -P\n      commit: ${sha}\n      quote: ${realpathSync(clone)}\n      claim: The job ran in the clone\n`
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(cites), () => undefined, '')))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  expect(existsSync(log)).toBe(true)
  expect(headSha(clone)).toBe(sha)
  expect(JSON.parse(maybe(w.root, 1, 'runs.json') ?? '')).toEqual([{ command: 'pwd -P', output: `${realpathSync(clone)}\n` }])
})

test("a non-fuzz-rig measurer's long job runs in srcDir", async () => {
  const dir = home()
  const w = researching(MEASURE)
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(`${PWD}**Output:** ~/cf_work/job/\n`, () => undefined, '')))
    .toMatchObject({ outcome: 'pass', held: true })
  await vi.waitFor(() => { expect(existsSync(join(dir, 'cf_work/job/job.exit'))).toBe(true) })
  expect(readFileSync(join(dir, 'cf_work/job/job.log'), 'utf8')).toBe(`${realpathSync(srcDir(w.root, 1))}\n`)
  expect(existsSync(join(dir, 'cf_work/measure/1'))).toBe(false)
})

const SCORED = 'fuzz-bench/suites/fizz/euler-earn-m01'

const TOML = '[profile.default]\nsrc = "src"\n'

const committed = (cwd: string): string => {
  git(cwd, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'c'])
  return headSha(cwd)
}

/** `remotes/org/proj` with `lib/dep` a submodule of `remotes/org/dep`; its HEAD. */
const proj = (w: World): string => {
  const [dep, at] = [join(w.root, 'remotes/org/dep'), join(w.root, 'remotes/org/proj')]
  for (const dir of [dep, at]) {
    mkdirSync(dir, { recursive: true })
    git(dir, ['init', '-q'])
  }
  writeFileSync(join(dep, 'Dep.sol'), 'contract Dep {}\n')
  git(dep, ['add', 'Dep.sol'])
  committed(dep)
  git(at, ['submodule', 'add', '-q', dep, 'lib/dep'])
  return committed(at)
}

const suited = (scored = true): World => {
  vi.stubEnv('GIT_CONFIG_COUNT', '1')
  vi.stubEnv('GIT_CONFIG_KEY_0', 'protocol.file.allow')
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'always')
  const w = researching(`${MEASURE}**Suite:** 2\n`)
  putPlan(w.db, { id: 2, pipe_id: 1, target_id: null, template: 'bench', state: 'done', queued_at: plan(w.db, 1).queued_at, step: 4, retries: 0 })
  put(w.root, 2, 'target.yml', 'target: euler-earn-m01\ngenerator: fizz\n')
  put(w.root, 2, 'generate.json', JSON.stringify({ suite: 'test/fizz', tokens: 1, seconds: 1 }))
  put(w.root, 2, 'checkout.json', JSON.stringify({ repo: 'org/proj', fix: 'x', pre_fix: proj(w) }))
  if (scored) {
    mkdirSync(join(planDir(w.root, 2), SCORED, 'root'), { recursive: true })
    put(w.root, 2, `${SCORED}/FizzTest.sol`, 'contract FizzTest {}\n')
    put(w.root, 2, `${SCORED}/root/foundry.toml`, TOML)
  }
  return w
}

const installed = async (w: World): Promise<string> => {
  const head = headed(w)
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), () => undefined)))
    .toMatchObject({ outcome: 'pass' })
  expect(ran(w)).toEqual(['measurer'])
  return join(srcDir(w.root, 1), '.cf/measure/suite')
}

const unsuited = async (w: World): Promise<unknown> => {
  const got = await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry('x')), () => undefined))
  expect(ran(w)).toEqual([])
  return got
}

test('suite D1: a Suite line clones the plan at its pre_fix', async () => {
  const w = suited()
  const into = await installed(w)
  expect(headSha(into)).toBe((JSON.parse(maybe(w.root, 2, 'checkout.json') ?? '') as { pre_fix: string }).pre_fix)
  expect(readFileSync(join(into, 'lib/dep/Dep.sol'), 'utf8')).toBe('contract Dep {}\n')
})

test('suite D2: the suite lands at test/<target>, root/ on top', async () => {
  const w = suited()
  const into = await installed(w)
  expect(readFileSync(join(into, 'test/euler-earn-m01/FizzTest.sol'), 'utf8')).toBe('contract FizzTest {}\n')
  expect(readFileSync(join(into, 'foundry.toml'), 'utf8')).toBe(TOML)
  expect(existsSync(join(into, 'test/euler-earn-m01/root'))).toBe(false)
  for (const name of ['FizzTest.sol', 'root/foundry.toml']) expect(existsSync(join(planDir(w.root, 2), SCORED, name))).toBe(true)
})

test('suite D3: a Suite plan with no checkout.json is refused', async () => {
  const w = suited()
  rmSync(join(planDir(w.root, 2), 'checkout.json'))
  expect(await unsuited(w)).toEqual({ outcome: 'refuse', spans: ['ask.md'], note: 'plan 2 has no checkout.json' })
  expect(eventsOf(w.db, 1, 'research.unsuited')).toMatchObject([{ message: '**Suite:** 2: plan 2 has no checkout.json' }])
})

test('suite D4: a pre_fix the remote lacks is refused', async () => {
  const w = suited()
  put(w.root, 2, 'checkout.json', JSON.stringify({ repo: 'org/proj', fix: 'x', pre_fix: 'f'.repeat(40) }))
  expect(await unsuited(w)).toMatchObject({ outcome: 'refuse', spans: ['ask.md'], note: expect.stringContaining('fetch -q --depth 1') as unknown })
  expect(eventsOf(w.db, 1, 'research.unsuited')).toHaveLength(1)
  expect(existsSync(join(srcDir(w.root, 1), '.cf/measure/suite/test'))).toBe(false)
})

test('suite: a Suite plan with no scored suite is refused', async () => {
  const w = suited(false)
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry('x')), () => undefined)))
    .toEqual({ outcome: 'refuse', spans: ['ask.md'], note: 'plan 2 has no fuzz-bench/suites/fizz/euler-earn-m01' })
  expect(ran(w)).toEqual([])
  expect(eventsOf(w.db, 1, 'research.unsuited')).toMatchObject([{ message: '**Suite:** 2: plan 2 has no fuzz-bench/suites/fizz/euler-earn-m01' }])
})

const UNBASHED = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Kept the rest.' }] } })}\n`

const regathered = async (...left: string[]): Promise<unknown> => {
  const w = researching(MEASURE)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  for (const transcript of left) {
    expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), () => undefined, transcript)))
      .toMatchObject({ outcome: 'pass' })
  }
  return JSON.parse(maybe(w.root, 1, 'runs.json') ?? '')
}

test('runs D1: a repair run with no Bash call keeps earlier runs', async () => {
  expect(await regathered(TRANSCRIPT, UNBASHED)).toEqual([{ command: RUN, output: 'cold start:\n  41 ms' }])
})

test('runs D2: runs.json holds every run, oldest first', async () => {
  expect(await regathered(TRANSCRIPT, bashed('uv run warm.py', 'warm start:\n  9 ms')))
    .toEqual([{ command: RUN, output: 'cold start:\n  41 ms' }, { command: 'uv run warm.py', output: 'warm start:\n  9 ms' }])
})

test.each([ASK, `${ASK}\n## Parent ticket\n\n**Measure:** time the cold start\n`])('an ask with no own Measure line fires researcher', async (ask) => {
  const w = researching(ask)
  question(w.root, plan(w.db, 1))
  const [outcome, prompt] = await gathered(w)
  expect(outcome).toMatchObject({ outcome: 'pass' })
  expect(prompt).not.toContain('# HEAD')
  expect(ran(w)).toEqual(['researcher'])
  expect(maybe(w.root, 1, 'runs.json')).toBeNull()
})

test('fetch D1: a Measure line with Output fires measurer', async () => {
  const out = join(home(), 'cf_work/rubin-post')
  const w = researching(`${MEASURE}**Output:** ~/cf_work/rubin-post/\n`, null)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => seen.push(p))))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  const [packet] = seen
  expect(packet?.prompt).toContain(`# Output\n\n${out}`)
  expect(packet?.reads).toEqual([out])
  expect(packet?.refuse(join(out, 'sources.md'))).toBeNull()
  expect(packet?.refuse('.cf/measure/recheck.py')).toBeNull()
  for (const path of [join(out, '../other/x'), 'src/x.ts']) expect(packet?.refuse(path)).toMatchObject({ origin_ref: 'seat.write_paths' })
  expect(ran(w)).toEqual(['measurer'])
})

test('fetch D1: an Output line fires fetcher into its folder', async () => {
  const out = join(home(), 'cf_work/rubin-post')
  const w = researching(`${ASK}**Output:** ~/cf_work/rubin-post/\n`)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  let made = false
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => { seen.push(p); made = existsSync(out) })))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('fetcher: answer.md written') as unknown })
  const [packet] = seen
  expect(made).toBe(true)
  expect(packet?.prompt).toContain(`# HEAD\n\n${head}\n\n# Output\n\n${out}`)
  expect(packet?.reads).toEqual([out])
  expect(packet?.refuse(join(out, 'data.json'))).toBeNull()
  expect(packet?.refuse('src/x.ts')).toMatchObject({ origin_ref: 'seat.write_paths' })
  expect(ran(w)).toEqual(['fetcher'])
  expect(JSON.parse(maybe(w.root, 1, 'runs.json') ?? '')).toEqual([{ command: RUN, output: 'cold start:\n  41 ms' }])
})

test.each(['/tmp/x', '~/cf_work/../x', '~/cf_work', '~/.ssh/config'])('fetch D2: Output %s is refused at gather', async (named) => {
  const dir = home()
  const w = researching(`${ASK}**Output:** ${named}\n`)
  question(w.root, plan(w.db, 1))
  expect((await gathered(w))[0]).toEqual({ outcome: 'refuse', spans: ['ask.md'], note: `**Output:** ${named} is not a folder under ~/cf_work/` })
  expect(ran(w)).toEqual([])
  expect(readdirSync(dir)).toEqual([])
})

test('a prose Output fires measurer into the plan folder', async () => {
  const out = join(home(), 'cf_work/1')
  const w = researching(`${MEASURE}**Output:** the counts and the matched-object table on this issue.\n`, null)
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const seen: Packet[] = []
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => seen.push(p))))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  expect(seen[0]?.prompt).toContain(`# Output\n\n${out}`)
  expect(seen[0]?.reads).toEqual([out])
  expect(existsSync(out)).toBe(true)
  expect(ran(w)).toEqual(['measurer'])
})

test('a prose Output names the plan folder', () => {
  const dir = home()
  const w = researching(`${ASK}**Output:** the table on this issue.\n`)
  expect(output(w.root, plan(w.db, 1))).toBe(join(dir, 'cf_work/1'))
})

test('long job D2: a Run reply launches into the ask Output', async () => {
  const out = join(home(), 'cf_work/timed')
  const w = researching(`${MEASURE}**Output:** ~/cf_work/timed/\n`)
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring('**Run:** echo measured\n', () => undefined)))
    .toMatchObject({ outcome: 'pass', held: true, note: 'long job started: echo measured' })
  expect(JSON.parse(maybe(w.root, 1, 'job.json') ?? '')).toMatchObject({ command: 'echo measured', out })
})

const REASON = 'needs a script this checkout does not hold'
const NEEDS_BUILD = `This needs the network.\n\n\`\`\`\n---\noutcome: needs_build\nreason: ${REASON}\n---\n\`\`\`\n`

/** The measurer answers needs_build and the fetcher `reply`. */
const unbuilt = (reply: string, seen: (packet: Packet) => void): Provider => ({
  name: 'claude-agent-sdk',
  fire: (packet) => measuring(packet.prompt.includes('# fetcher\n') ? reply : NEEDS_BUILD, seen).fire(packet),
})

test('ruling D1/D2: a measurer needs_build reruns on fetcher', async () => {
  const out = join(home(), 'cf_work/1401a')
  const w = researching(MEASURE)
  const head = headed(w)
  expect(rule(w.db, w.root, plan(w.db, 1), 'director', '**Output:** ~/cf_work/1401a/')).toBe('ask.md')
  expect(maybe(w.root, 1, 'ask.md')).toMatch(/\n\*\*Output:\*\* ~\/cf_work\/1401a\/\n$/)
  question(w.root, plan(w.db, 1))
  let prompt = ''
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), unbuilt(fence(entry(head)), (p) => { prompt = p.prompt })))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('fetcher: answer.md written') as unknown })
  expect(prompt).toContain(`# Output\n\n${out}`)
  expect(existsSync(out)).toBe(true)
  expect(ran(w)).toEqual(['measurer', 'fetcher'])
})

test('a ruled Output wins over the ask Output at gather', async () => {
  const out = join(home(), 'cf_work/1401b')
  const w = researching(`${ASK}**Output:** /tmp/x\n`)
  const head = headed(w)
  rule(w.db, w.root, plan(w.db, 1), 'director', '**Output:** ~/cf_work/1401b/')
  expect(output(w.root, plan(w.db, 1))).toBe(out)
  question(w.root, plan(w.db, 1))
  let prompt = ''
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => { prompt = p.prompt })))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('fetcher: answer.md written') as unknown })
  expect(prompt).toContain(`# Output\n\n${out}`)
  expect(ran(w)).toEqual(['fetcher'])
})

test.each(['~/cf_work/../x', '~/.ssh/config'])('ruling D3: Output %s is written', (named) => {
  home()
  const w = researching()
  expect(rule(w.db, w.root, plan(w.db, 1), 'director', `**Output:** ${named}`)).toBe('ask.md')
  expect(maybe(w.root, 1, 'ask.md')).toContain(`\n**Output:** ${named}\n`)
})

test('ruling D4: a pr_path Output ruling applies', () => {
  home()
  const w = world()
  expect(rule(w.db, w.root, plan(w.db, 1), 'director', '**Output:** ~/cf_work/x/')).toBe('ask.md')
})

const NEEDS_RUN = 'This needs a timed run.\n\n```\n---\noutcome: needs_run\n---\n```\n'

test('needs_run D1: a researcher needs_run hands to the measurer', async () => {
  const w = researching()
  const head = headed(w)
  question(w.root, plan(w.db, 1))
  const prompts: string[] = []
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(fence(entry(head)), (p) => prompts.push(p.prompt), TRANSCRIPT, NEEDS_RUN)))
    .toMatchObject({ outcome: 'pass', note: expect.stringContaining('measurer: answer.md written') as unknown })
  expect(ran(w)).toEqual(['researcher', 'measurer'])
  expect(prompts[1]).toContain(`# HEAD\n\n${head}`)
  expect(JSON.parse(maybe(w.root, 1, 'runs.json') ?? '')).toEqual([{ command: RUN, output: 'cold start:\n  41 ms' }])
})

test('needs_run D2: a handed measurer needs_run refuses its fence', async () => {
  const w = researching()
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(NEEDS_RUN, () => undefined, TRANSCRIPT, NEEDS_RUN)))
    .toMatchObject({ outcome: 'refuse', spans: ['researcher.fence'] })
  expect(ran(w)).toEqual(['researcher', 'measurer'])
})

test('needs_run D2: a measurer needs_run reply refuses its fence', async () => {
  const w = researching(MEASURE)
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(NEEDS_RUN, () => undefined)))
    .toMatchObject({ outcome: 'refuse', spans: ['researcher.fence'] })
  expect(ran(w)).toEqual(['measurer'])
})

const UNBUILT = 'research → machine: the measurer needs a build'

test('needs_build D1: a measurer needs_build moves to build', async () => {
  const w = researching(MEASURE, 1, ORIGIN)
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(NEEDS_BUILD, () => undefined)))
    .toEqual({ outcome: 'pass', spans: [], note: 'measurer: the measurer needs a build: sent to the machine lane', rewind: 0 })
  expect(plan(w.db, 1)).toMatchObject({ template: 'pr_path', lane: 'machine', step: 0, state: 'queued' })
  expect(eventsOf(w.db, 1, 'return')).toMatchObject([{ actor: 'tick', message: UNBUILT }])
  expect(maybe(w.root, 1, 'ask.md')).toMatch(new RegExp(`\\n## Why the measurer needs a build\\n\\n${REASON}\\n$`))
  expect(maybe(w.root, 1, 'question.md')).toBeNull()
  expect(maybe(w.root, 1, 'answer.md')).toBeNull()
  expect(maybe(w.root, 1, 'sources.json')).toBeNull()
  expect(maybe(w.root, 1, 'runs.json')).toBeNull()
})

test.each(['', 'reason:  \n'])('a reasonless measurer needs_build refuses (%j)', async (reason) => {
  const w = researching(MEASURE, 1, ORIGIN)
  headed(w)
  question(w.root, plan(w.db, 1))
  const ask = maybe(w.root, 1, 'ask.md')
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(`---\noutcome: needs_build\n${reason}---\n`, () => undefined)))
    .toMatchObject({ outcome: 'refuse', spans: ['measurer.reason'], note: 'measurer: needs_build has no reason: line' })
  expect(plan(w.db, 1)).toMatchObject({ template: 'research' })
  expect(eventsOf(w.db, 1, 'return')).toEqual([])
  expect(maybe(w.root, 1, 'ask.md')).toBe(ask)
})

test('needs_build D1: a handed measurer needs_build moves to build', async () => {
  const w = researching(ASK, 1, ORIGIN)
  headed(w)
  question(w.root, plan(w.db, 1))
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(NEEDS_BUILD, () => undefined, TRANSCRIPT, NEEDS_RUN)))
    .toMatchObject({ outcome: 'pass', rewind: 0 })
  expect(plan(w.db, 1)).toMatchObject({ template: 'pr_path', lane: 'machine', step: 0 })
  expect(eventsOf(w.db, 1, 'return')).toMatchObject([{ message: UNBUILT }])
  expect(ran(w)).toEqual(['researcher', 'measurer'])
})

test('a fuzz-rig measurer needs_build names its clone', async () => {
  const clone = join(home(), 'cf_work/measure/1')
  const w = researching(RIGGED, 1, ORIGIN)
  fuzzRig(w)
  headed(w)
  question(w.root, plan(w.db, 1))
  await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(NEEDS_BUILD, () => undefined))
  expect(eventsOf(w.db, 1, 'return')).toMatchObject([{ actor: 'tick', message: `${UNBUILT} in ${clone}` }])
})

test('a fetcher needs_build on a fuzz-rig ask names its clone', async () => {
  const clone = join(home(), 'cf_work/measure/1')
  const w = researching(`${RIGGED}**Output:** ~/cf_work/rigged/\n`, 1, ORIGIN)
  fuzzRig(w)
  headed(w)
  question(w.root, plan(w.db, 1))
  await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), measuring(NEEDS_BUILD, () => undefined))
  expect(ran(w)).toEqual(['measurer', 'fetcher'])
  expect(eventsOf(w.db, 1, 'return')).toMatchObject([{ actor: 'tick', message: `${UNBUILT} in ${clone}` }])
})

test('needs_build D2: a ticked needs_build builds with no refusal', async () => {
  const w = researching(MEASURE, 1, ORIGIN)
  headed(w)
  for (let n = 0; n < 4 && eventsOf(w.db, 1, 'gather').length === 0; n += 1) await tick(w.db, w.root, measuring(NEEDS_BUILD, () => undefined))
  expect(plan(w.db, 1)).toMatchObject({ template: 'pr_path', step: 0 })
  expect(plan(w.db, 1).state).not.toBe('blocked_on_ceo')
  expect(maybe(w.root, 1, 'question.md')).toBeNull()
  expect(refusalsOf(w.db, 1)).toBe(0)
  expect(ran(w).filter((seat) => seat === 'measurer')).toHaveLength(1)
})

test('a re-laned measure job spends nothing until its wait lands', async () => {
  const w = researching(MEASURE, 1, ORIGIN)
  putPlan(w.db, { id: 2, pipe_id: 1, target_id: 1, template: 'research', state: 'blocked_on_ceo', queued_at: plan(w.db, 1).queued_at, step: 0, retries: 0 })
  held(w.db, 2, 'ceo', 'a person answers')
  hold(w.db, w.root, 1, 'waits on plan 2', new Date(), 2)
  returnToLane(w.db, 1)
  const provider = measuring(NEEDS_BUILD, () => undefined)
  for (let n = 0; n < 3; n += 1) await tick(w.db, w.root, provider)
  expect(ran(w)).toEqual([])
  expect(planRows(w.db)[0]).toMatchObject({ state: 'blocked_on_ceo', waits_on: 2 })
  end(w.db, 2, 'done')
  await tick(w.db, w.root, provider)
  expect(planRows(w.db)[0]).toMatchObject({ state: 'queued', waits_on: null })
  headed(w)
  for (let n = 0; n < 4 && eventsOf(w.db, 1, 'gather').length === 0; n += 1) await tick(w.db, w.root, provider)
  await tick(w.db, w.root, provider)
  expect(ran(w).filter((seat) => seat === 'measurer')).toHaveLength(1)
  expect(planRows(w.db)[0]).toMatchObject({ template: 'pr_path', step: 0 })
})

test('needs_build D2: a researcher needs_build refuses its fence', async () => {
  const w = researching()
  question(w.root, plan(w.db, 1))
  expect((await gathered(w, NEEDS_BUILD))[0]).toMatchObject({ outcome: 'refuse', spans: ['researcher.fence'] })
  expect(ran(w)).toEqual(['researcher'])
})

const cite = (commit: string, quote = 'cold start: 41 ms', command = RUN): object => ({ run: { command, commit, quote, claim: 'Cold start is 41 ms' } })

test('measure D2: a fence of run and url entries is written whole', () => {
  const w = researching()
  expect(sourced(w.db, w.root, plan(w.db, 1), fence(entry('abc1234'), LINKED))).toMatchObject({ outcome: 'pass' })
  expect(JSON.parse(maybe(w.root, 1, 'sources.json') ?? '')).toEqual([cite('abc1234'), ...(JSON.parse(SOURCES) as unknown[])])
})

test('measure D2: a run with an empty quote is unquoted', () => {
  const w = researching()
  expect(sourced(w.db, w.root, plan(w.db, 1), fence(entry('abc1234', ''))))
    .toEqual({ outcome: 'refuse', spans: ['researcher.unquoted'], note: `no quote for ${RUN}` })
})

const MOVED = ['https://github.com/o/r/blob/main/a.md', 'https://github.com/o/r/blob/master/a.md', 'https://raw.githubusercontent.com/o/r/main/a.pdf',
  'https://api.github.com/repos/o/r/commits/main', 'https://api.github.com/repos/o/r/git/trees/HEAD']

const SHA = '2aee380'.padEnd(40, '0')

const refOf = (url: string): string => url.replace(/^.*\/(main|master|HEAD)\b.*$/, '$1')

test.each(MOVED)('moving_ref D1 D2: %s is pinned at fetched_at', (url) => {
  const w = researching()
  const read = vi.fn<Read>(() => [{ sha: SHA }])
  const pinned = url.replace(refOf(url), SHA)
  expect(sourced(w.db, w.root, plan(w.db, 1), fence(LINKED.replace('https://a.example/doc', url)), read)).toMatchObject({ outcome: 'pass' })
  expect(read.mock.calls).toEqual([[['api', `repos/o/r/commits?sha=${refOf(url)}&until=2026-10-04T10:00:00Z&per_page=1`]]])
  expect(JSON.parse(maybe(w.root, 1, 'sources.json') ?? '')).toMatchObject([{ url: pinned }])
  expect(eventsOf(w.db, 1, 'research.pinned')).toEqual([{ actor: 'research', outcome: 'pass', message: `${url} → ${pinned}` }])
})

const BLOB = 'https://github.com/o/r/blob/main/a.md'

test.each([
  { why: 'throws', read: (): never => { throw new Error('HTTP 404') }, unpinned: [{ actor: 'research', outcome: 'refuse', message: `${BLOB}: HTTP 404` }] },
  { why: 'returns []', read: (): unknown => [], unpinned: [] },
])('moving_ref D3: a lookup that $why is refused', ({ read, unpinned }) => {
  const w = researching()
  expect(sourced(w.db, w.root, plan(w.db, 1), fence(LINKED.replace('https://a.example/doc', BLOB)), read))
    .toEqual({ outcome: 'refuse', spans: ['research.moving_ref'], note: `moving ref in ${BLOB}` })
  expect(maybe(w.root, 1, 'sources.json')).toBeNull()
  expect(eventsOf(w.db, 1, 'research.pinned')).toEqual([])
  expect(eventsOf(w.db, 1, 'research.unpinned')).toEqual(unpinned)
})

test('moving_ref D4: an inline moving link is pinned and fetched', async () => {
  const w = researching()
  const pinned = BLOB.replace('main', SHA)
  const reply = FOUND.replace('https://a.example/doc', BLOB).replace('The cap is 3 [source:1].', `The cap is 3 per ${BLOB} [source:1].`)
  expect(await gather(w.db, w.root, plan(w.db, 1), mapOf('research').at(1), stub(reply, 0, reply), () => [{ sha: SHA }])).toMatchObject({ outcome: 'pass' })
  expect(maybe(w.root, 1, 'answer.md')).toBe(`The cap is 3 per ${pinned} [source:1].${SECTIONS}`)
  expect(await check(w.db, w.root, plan(w.db, 1))).toMatchObject({ outcome: 'pass' })
  expect(fetched.mock.calls.map(([page]) => page)).toEqual([pinned])
})

test.each([...MOVED.map((url) => url.replace(/main|master|HEAD/, '2aee380')), `https://github.com/o/r/blob/${'a'.repeat(40)}/a.md`,
  'https://docs.example/main/a', 'https://a.example/doc'])('moving_ref D2 D3 D5: %s passes unlooked', (url) => {
  const w = researching()
  const read = vi.fn<Read>()
  expect(sourced(w.db, w.root, plan(w.db, 1), fence(LINKED.replace('https://a.example/doc', url)), read)).toMatchObject({ outcome: 'pass' })
  expect(read).not.toHaveBeenCalled()
})

const measured = (sources: (head: string) => object[], live?: string): ReturnType<typeof check> => {
  const w = researching(MEASURE)
  const head = headed(w)
  if (live !== undefined) writeFileSync(pending(planDir(w.root, 1), 'step-1'), live)
  put(w.root, 1, 'sources.json', JSON.stringify(sources(head)))
  put(w.root, 1, 'runs.json', JSON.stringify([{ command: RUN, output: 'cold start:\n  41 ms' }]))
  put(w.root, 1, 'answer.md', 'Cold start is 41 ms [source:1].')
  return check(w.db, w.root, plan(w.db, 1))
}

test('measure D3: a run cite at HEAD in runs.json passes unfetched', async () => {
  expect(await measured((head) => [cite(head)])).toEqual({ outcome: 'pass', spans: [], note: '1 sentence(s) checked against 0 url(s)' })
  expect(fetched).not.toHaveBeenCalled()
})

test('measure D4: a run cite off HEAD is run_commit', async () => {
  expect(await measured(() => [cite('0000000')])).toEqual({ outcome: 'refuse', spans: ['research.run_commit'],
    note: expect.stringContaining(`for "Cold start is 41 ms [source:1]." (${RUN})`) as unknown })
})

test.each([[RUN, '42 ms'], [`${RUN} --cold`, 'cold start: 41 ms']])('measure D5: an unrun command or quote is run_missing', async (command, quote) => {
  expect(await measured((head) => [cite(head, quote, command)], bashed(command, quote))).toEqual({ outcome: 'refuse', spans: ['research.run_missing'],
    note: `quote not in the run's output for "Cold start is 41 ms [source:1]." (${command})` })
})

test('measure D6: a run source is listed by command and commit', () => {
  const { w, wire } = reviewed()
  put(w.root, 1, 'sources.json', JSON.stringify([cite('abc1234')]))
  record(w.db, w.root, plan(w.db, 1), wire)
  const finding = readFileSync(join(findings(w), named), 'utf8')
  expect(finding).toContain(`## Sources\n\n1. \`${RUN}\` at abc1234: "cold start: 41 ms"\n`)
  expect(finding).not.toContain('undefined')
  expect(JSON.parse(posts(w.db)[0]?.sources ?? '')).toEqual([{ claim: 'Cold start is 41 ms', ref: `\`${RUN}\` at abc1234` }])
})
