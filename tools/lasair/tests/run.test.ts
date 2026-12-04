import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { expect, test } from 'vitest'
import { HOST, PAGE, annotated, type Options } from '../run.ts'

const RUN = join(import.meta.dirname, '..', 'run.ts')
const BIG = '169298433024229385'

interface Reply { status: number; body: string }
interface Sent { url: string; auth: string; form: URLSearchParams }
interface Asked { topic: string; offset: number }

const rows = (n: number, from = 0) => JSON.stringify([...Array(n).keys()].map((i) => ({ diaObjectId: from + i, classification: 'SN Ia', classdict: null })))

function lasair(reply: (asked: Asked) => Reply, files: Record<string, string | Buffer> = {}) {
  const sent: Sent[] = []
  const get = ((url: string, init?: RequestInit) => {
    if (!url.startsWith(HOST)) return Promise.resolve(new Response(files[url] ?? null, { status: url in files ? 200 : 404 }))
    const form = new URLSearchParams(init?.body as URLSearchParams)
    sent.push({ url, auth: new Headers(init?.headers).get('Authorization') ?? '', form })
    const { status, body } = reply({ topic: form.get('tables')?.split(':')[1] ?? '', offset: Number(form.get('offset')) })
    return Promise.resolve(new Response(body, { status }))
  }) as typeof fetch
  return { get, sent }
}

function opts(given: Partial<Options> = {}): Options {
  const dir = mkdtempSync(join(tmpdir(), 'lasair-'))
  const ids = join(dir, 'truth.json')
  writeFileSync(ids, '[]')
  return { topics: ['ampel'], ids: [ids], since: '61000', budget: 10, out: join(dir, 'out'), ...given }
}

const logged = (o: Options) => readFileSync(join(o.out, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)

test('posts the query form with the token and pages until short', async () => {
  const { get, sent } = lasair(({ offset }) => ({ status: 200, body: rows(offset === 0 ? PAGE : 2, offset) }))
  expect((await annotated(opts(), get, 'tok')).calls).toBe(2)
  expect(sent.map((s) => [s.url, s.auth, s.form.get('offset')])).toEqual([[`${HOST}query/`, 'Token tok', '0'], [`${HOST}query/`, 'Token tok', String(PAGE)]])
  expect(Object.fromEntries(sent[0]?.form ?? [])).toEqual({
    tables: 'objects,annotator:ampel',
    selected: 'objects.diaObjectId,ampel.classification,ampel.version,ampel.explanation,ampel.classdict,ampel.url',
    conditions: 'objects.lastDiaSourceMjdTai > 61000 ORDER BY objects.diaObjectId',
    limit: String(PAGE), offset: '0',
  })
})

test('logs every call, including 400 and 429', async () => {
  const o = opts({ topics: ['ampel', 'fink'] })
  const { get } = lasair(({ topic }) => topic === 'ampel' ? { status: 400, body: '{"error":"no"}' } : { status: 429, body: '{"detail":"Request limit exceeded."}' })
  await annotated(o, get, 'tok')
  expect(logged(o)).toEqual([
    { at: expect.any(String) as string, topic: 'ampel', offset: 0, status: 400, rows: 0 },
    { at: expect.any(String) as string, topic: 'fink', offset: 0, status: 429, rows: 0 },
  ])
})

test('stops at the budget and names what it did not fetch', async () => {
  const o = opts({ topics: ['ampel', 'fink'], budget: 1 })
  const { get, sent } = lasair(({ offset }) => ({ status: 200, body: rows(PAGE, offset) }))
  const { md, calls } = await annotated(o, get, 'tok')
  expect([calls, sent.length, logged(o).length]).toEqual([1, 1, 1])
  expect(md).toContain(`Not fetched: \`ampel\` from offset ${String(PAGE)} (budget of 1 calls reached)`)
  expect(md).toContain('Not fetched: `fink` from offset 0 (budget of 1 calls reached)')
  expect(readFileSync(join(o.out, 'counts.md'), 'utf8')).toBe(md)
})

test('makes no call after a 429', async () => {
  const o = opts({ topics: ['ampel', 'fink'] })
  const { get, sent } = lasair(() => ({ status: 429, body: 'Request limit exceeded. Either wait an hour' }))
  const { md } = await annotated(o, get, 'tok')
  expect(sent.map((s) => s.form.get('tables'))).toEqual(['objects,annotator:ampel'])
  expect(md).toContain('Not fetched: `ampel` from offset 0 (throttled: Request limit exceeded. Either wait an hour)')
  expect(md).toContain('Not fetched: `fink` from offset 0')
})

test('records a topic error and still runs the next topic', async () => {
  const deny = '{"error":"Error: you do not have permission to access annotator ampel"}'
  const { get, sent } = lasair(({ topic }) => topic === 'ampel' ? { status: 400, body: deny } : { status: 200, body: rows(3) })
  const { md } = await annotated(opts({ topics: ['ampel', 'fink'] }), get, 'tok')
  expect(sent).toHaveLength(2)
  expect(md).toContain(`| ampel | 0 |  |  | ${deny} |`)
  expect(md).toContain('| fink | 3 | SN Ia |  |  |')
})

test('counts each id set against each topic, skipping type none', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lasair-'))
  const truth = join(dir, 'truth.json')
  writeFileSync(truth, `[{"id":${BIG},"type":"SN Ia"},{"id":2,"type":"none"},{"id":3,"type":"SN II"},{"id":4,"type":"SN II"}]`)
  const objects = 'https://example.org/data/objects/2026-12-01.jsonl.gz'
  const ampel = `[{"diaObjectId":${BIG},"classification":"SNIa","classdict":"{\\"SNIa\\":0.9}"},{"diaObjectId":2,"classification":"SNIa","classdict":null}]`
  const fink = '[{"diaObjectId":3,"classification":"KN","classdict":{"KN":0.2,"SN":0.8}},{"diaObjectId":5,"classification":"SN","classdict":{}}]'
  const { get } = lasair(({ topic }) => ({ status: 200, body: topic === 'ampel' ? ampel : fink }), { [objects]: gzipSync(`{"id":3}\n{"id":5}\n`) })
  const { md } = await annotated({ topics: ['ampel', 'fink'], ids: [truth, objects], since: '61000', budget: 5, out: join(dir, 'out') }, get, 'tok')
  expect(md).toBe([
    '## Sets', `| set | ids | ampel | fink | any but ampel |\n| --- | --- | --- | --- | --- |\n| ${truth} | 3 | 1 | 1 | 1 |\n| ${objects} | 2 | 0 | 2 | 2 |`,
    '## Labels', `| set | diaObjectId | topic | classification |\n| --- | --- | --- | --- |\n| ${truth} | ${BIG} | ampel | SNIa |\n| ${truth} | 3 | fink | KN |\n`
      + `| ${objects} | 3 | fink | KN |\n| ${objects} | 5 | fink | SN |`,
    '## Topics', '| topic | rows | classifications | classdict keys | error |\n| --- | --- | --- | --- | --- |\n| ampel | 2 | SNIa | SNIa |  |\n| fink | 2 | KN, SN | KN, SN |  |',
  ].join('\n\n') + '\n')
})

test.each([
  { given: 'no --budget', args: { budget: undefined }, says: '--budget must be an integer from 1 to 89' },
  { given: 'a --budget of 2.5', args: { budget: '2.5' }, says: '--budget must be' },
  { given: 'a --budget of 0', args: { budget: '0' }, says: '--budget must be' },
  { given: 'a --budget of 90', args: { budget: '90' }, says: '--budget must be' },
  { given: 'an --out outside .cf/measure', args: { out: '.cf/other' }, says: '--out must be a folder inside .cf/measure/' },
  { given: 'an --out of .cf/measure itself', args: { out: '.cf/measure' }, says: '--out must be' },
  { given: 'an --out climbing out of .cf/measure', args: { out: '.cf/measure/../x' }, says: '--out must be' },
  { given: 'an --since that is not an MJD', args: { since: '1 OR 1=1' }, says: '--since must be an MJD' },
  { given: 'a --topics that is not a topic', args: { topics: 'a b' }, says: '--topics must name' },
  { given: 'no LASAIR_LSST_TOKEN', args: {}, says: 'LASAIR_LSST_TOKEN is not set', token: '' },
])('refuses $given with exit 1 before any call', ({ args, says, token = 'tok' }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'lasair-'))
  const given = Object.entries({ topics: 'ampel', ids: 'truth.json', since: '61000', budget: '5', out: '.cf/measure/1', ...args })
    .flatMap(([k, v]) => v === undefined ? [] : [`--${k}`, v])
  const ran = spawnSync(process.execPath, [RUN, ...given], { cwd, encoding: 'utf8', env: { ...process.env, LASAIR_LSST_TOKEN: token, CF_ENV_FILE: join(cwd, 'env') } })
  expect([ran.status, ran.stdout]).toEqual([1, ''])
  expect(ran.stderr).toContain(says)
  expect(existsSync(join(cwd, '.cf'))).toBe(false)
})
