import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { Read } from '../../cli/gh.ts'
import { migrate, open } from '../../store/index.ts'
import { planEvents } from '../../store/trail.ts'
import { CAP, pinned, vendored } from '../upstream.ts'
import { put, srcDir } from '../workspace.ts'

const repo = join(import.meta.dirname, '../..')

const SHA = 'a'.repeat(40)

const README = 'hello\n'

function seeded() {
  const db = open(':memory:')
  migrate(db, join(repo, 'schema'))
  db.exec(readFileSync(join(repo, 'runner/tests/fixtures/waiting.sql'), 'utf8'))
  return db
}

function reader(answer: unknown) {
  const asked: string[][] = []
  return { asked, read: (args: string[]) => { asked.push(args); return answer } }
}

const rows = (db: ReturnType<typeof seeded>): unknown[] =>
  planEvents(db, 7).filter((e) => e.kind === 'github_read')

const hex = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')

test('a pinned file comes back decoded and logs one row', () => {
  const db = seeded()
  const file = { type: 'file', encoding: 'base64', size: 6, path: 'README.md', content: `${Buffer.from(README).toString('base64')}\n` }
  const { asked, read } = reader(file)
  expect(pinned(db, 7, { repo: 'github.com/o/r', sha: SHA, path: 'README.md' }, read)).toEqual({ content: [{ type: 'text', text: README }] })
  expect(asked).toEqual([['api', `repos/o/r/contents/README.md?ref=${SHA}`]])
  expect(rows(db)).toEqual([{ kind: 'github_read', actor: 'brief_writer', outcome: 'pass', run: null,
    message: `o/r@${SHA} README.md 6 bytes sha256 ${hex(README)}`, pointer: `https://github.com/o/r/blob/${SHA}/README.md` }])
})

test('a read made for coo_lite logs actor coo_lite', () => {
  const db = seeded()
  const { read } = reader({ type: 'file', encoding: 'base64', size: 6, path: 'README.md', content: Buffer.from(README).toString('base64') })
  pinned(db, 7, { repo: 'github.com/o/r', sha: SHA, path: 'README.md' }, read, 'coo_lite')
  expect(rows(db)).toMatchObject([{ actor: 'coo_lite' }])
})

test('a directory lists one line per entry and logs the listing', () => {
  const db = seeded()
  const { read } = reader([{ type: 'file', name: 'a.ts', path: 'src/a.ts', size: 3, sha: 'x' }, { type: 'dir', name: 'b', path: 'src/b', size: 0, sha: 'y' }])
  const listing = 'file\tsrc/a.ts\t3\ndir\tsrc/b\t0'
  expect(pinned(db, 7, { repo: 'https://github.com/o/r.git', sha: SHA, path: 'src' }, read).content[0]?.text).toBe(listing)
  expect(rows(db)).toMatchObject([{ message: `o/r@${SHA} src ${String(listing.length)} bytes sha256 ${hex(listing)}` }])
})

test.each(['main', 'v1.0.0', 'aaaaaaa'])('ref %s is refused before any read', (sha) => {
  const db = seeded()
  const { asked, read } = reader({})
  expect(pinned(db, 7, { repo: 'github.com/o/r', sha, path: 'a' }, read).isError).toBe(true)
  expect(asked).toEqual([])
  expect(rows(db)).toMatchObject([{ kind: 'github_read', outcome: 'refuse', pointer: null, run: null }])
})

test('a bare owner/repo reads as github.com/owner/repo', () => {
  const file = { type: 'file', encoding: 'base64', size: 6, path: 'README.md', content: Buffer.from(README).toString('base64') }
  const logs = (at: string): unknown[] => {
    const db = seeded()
    const { asked, read } = reader(file)
    pinned(db, 7, { repo: at, sha: SHA, path: 'README.md' }, read)
    return [asked, rows(db)]
  }
  expect(logs('o/r')).toEqual(logs('github.com/o/r'))
  expect(logs('o/r')[0]).toEqual([['api', `repos/o/r/contents/README.md?ref=${SHA}`]])
})

test.each(['gitlab.com/o/r', 'https://example.com/o/r'])('repo %s is refused before any read', (at) => {
  const db = seeded()
  const { asked, read } = reader({})
  expect(pinned(db, 7, { repo: at, sha: SHA, path: 'a' }, read).isError).toBe(true)
  expect(asked).toEqual([])
  expect(rows(db)).toMatchObject([{ kind: 'github_read', outcome: 'refuse', pointer: null, run: null }])
})

test('a file over the cap is refused; a path ref leaves the pin', () => {
  const db = seeded()
  const { asked, read } = reader({ type: 'file', encoding: 'base64', size: CAP + 1, path: 'a?ref=main', content: '' })
  const got = pinned(db, 7, { repo: 'github.com/o/r', sha: SHA, path: 'a?ref=main' }, read)
  expect(got.isError).toBe(true)
  expect(got.content[0]?.text).toContain('pass lines: "<from>-<to>"')
  expect(asked).toEqual([['api', `repos/o/r/contents/a%3Fref%3Dmain?ref=${SHA}`]])
  expect(rows(db)).toMatchObject([{ kind: 'github_read', outcome: 'refuse', pointer: null, run: null }])
})

const numbered = (from: number, to: number): string => [...Array(to - from + 1).keys()].map((i) => `line ${String(from + i)}`).join('\n')

const LONG = `${numbered(1, 30_000)}\n`

const long = (): ReturnType<typeof reader> =>
  reader({ type: 'file', size: Buffer.byteLength(LONG), content: Buffer.from(LONG).toString('base64') })

test('a line range of a file over the cap returns those lines', () => {
  const db = seeded()
  const part = numbered(10, 20)
  expect(pinned(db, 7, { repo: 'o/r', sha: SHA, path: 'big.rs', lines: '10-20' }, long().read))
    .toEqual({ content: [{ type: 'text', text: part }] })
  expect(rows(db)).toMatchObject([{ outcome: 'pass', message: `o/r@${SHA} big.rs lines 10-20 ${String(part.length)} bytes sha256 ${hex(part)}` }])
})

test.each(['10', 'x-3', '0-3', '20-10'])('lines %s is refused before any read', (lines) => {
  const db = seeded()
  const { asked, read } = long()
  expect(pinned(db, 7, { repo: 'o/r', sha: SHA, path: 'big.rs', lines }, read).content[0]?.text)
    .toBe(`${lines} is not <from>-<to> with 1 <= from <= to`)
  expect(asked).toEqual([])
  expect(rows(db)).toMatchObject([{ outcome: 'refuse' }])
})

test.each([
  ['10-30001', 'the file has 30000 lines'],
  ['1-20000', 'over the 100000 cap'],
])('lines %s past the end or over the cap are refused', (lines, why) => {
  const db = seeded()
  expect(pinned(db, 7, { repo: 'o/r', sha: SHA, path: 'big.rs', lines }, long().read).content[0]?.text).toContain(why)
  expect(rows(db)).toMatchObject([{ outcome: 'refuse' }])
})

test('lines on a directory listing is refused', () => {
  const db = seeded()
  const { read } = reader([{ type: 'file', path: 'src/a.ts', size: 3 }])
  expect(pinned(db, 7, { repo: 'o/r', sha: SHA, path: 'src', lines: '1-2' }, read))
    .toEqual({ content: [{ type: 'text', text: 'lines on a directory listing' }], isError: true })
  expect(rows(db)).toMatchObject([{ outcome: 'refuse' }])
})

const PIN = '4120d171a397c153ced2e1d7e683d5a8c7f84b98'

const BYTES = Buffer.from([0xff, 0x00, 0x0a])

const GOOD = `- \`tests/fixtures/sky-schema/object.json\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`

const at = (path: string): string => `repos/caliperforge/sky-schema/contents/${path}?ref=${PIN}`

const blobAt = (sha: string): string => `repos/caliperforge/sky-schema/git/blobs/${sha}`

const gitHash = (bytes: Buffer): string => createHash('sha1').update(`blob ${String(bytes.length)}\0`).update(bytes).digest('hex')

const BIG = Buffer.alloc(CAP + 1, 'ab\n\xff')

const BIG_SHA = gitHash(BIG)

const ODD = 'b'.repeat(40)

const blobOf = (sha: string): unknown => ({ sha, encoding: 'base64', content: BIG.toString('base64').replace(/.{60}/g, '$&\n') })

function upstream(): { asked: string[][]; read: Read } {
  const asked: string[][] = []
  const answers: Record<string, unknown> = {
    [at('schema/object.json')]: { type: 'file', size: 3, content: BYTES.toString('base64') },
    [at('schema')]: [{ type: 'file', path: 'schema/object.json', size: 3 }],
    [at('big.json')]: { type: 'file', size: BIG.length, sha: BIG_SHA, content: '' },
    [blobAt(BIG_SHA)]: blobOf(BIG_SHA),
    [at('odd.json')]: { type: 'file', size: BIG.length, sha: ODD, content: '' },
    [blobAt(ODD)]: blobOf(ODD),
    [at('lost.json')]: { type: 'file', size: BIG.length, sha: 'c'.repeat(40), content: '' },
  }
  return { asked, read: (args) => {
    asked.push(args)
    const got = answers[args[1] ?? '']
    if (got === undefined) throw new Error('HTTP 404')
    return got
  } }
}

function briefed(vendor: string): string {
  const root = mkdtempSync(join(tmpdir(), 'cf-vendor-'))
  put(root, 7, 'issue.md', `# Ask\n\n## Files\n\n- \`a.ts\`\n\n${vendor}## Tests\n\n- \`b.ts\`\n`)
  return root
}

test('a vendored row lands its exact bytes in a new folder', () => {
  const db = seeded()
  const root = briefed(`## Vendored\n\n${GOOD}\n\n`)
  const { asked, read } = upstream()
  expect(vendored(db, root, 7, read)).toBeNull()
  expect(readFileSync(join(srcDir(root, 7), 'tests/fixtures/sky-schema/object.json'))).toEqual(BYTES)
  expect(asked).toEqual([['api', at('schema/object.json')]])
  expect(rows(db)).toEqual([{ kind: 'github_read', actor: 'machine', outcome: 'pass', run: null,
    message: `caliperforge/sky-schema@${PIN} schema/object.json 3 bytes sha256 ${hex(BYTES)}`,
    pointer: `https://github.com/caliperforge/sky-schema/blob/${PIN}/schema/object.json` }])
})

test('a vendored file over the cap lands through its git blob', () => {
  expect(gitHash(Buffer.from(README))).toBe('ce013625030ba8dba906f756967f9e9ca394464a')
  const db = seeded()
  const root = briefed(`## Vendored\n\n- \`tests/big.json\` — github.com/caliperforge/sky-schema@${PIN} big.json\n\n`)
  const { asked, read } = upstream()
  expect(vendored(db, root, 7, read)).toBeNull()
  expect(readFileSync(join(srcDir(root, 7), 'tests/big.json'))).toEqual(BIG)
  expect(asked).toEqual([['api', at('big.json')], ['api', blobAt(BIG_SHA)]])
  expect(rows(db)).toEqual([{ kind: 'github_read', actor: 'machine', outcome: 'pass', run: null,
    message: `caliperforge/sky-schema@${PIN} big.json ${String(BIG.length)} bytes sha256 ${hex(BIG)}`,
    pointer: `https://github.com/caliperforge/sky-schema/blob/${PIN}/big.json` }])
})

const ranged = (lines: string): string => `- \`big.json\` — github.com/caliperforge/sky-schema@${PIN} big.json lines ${lines}`

const LINES = BIG.toString('utf8').split('\n')

test('a vendored row with lines lands those lines of its git blob', () => {
  const db = seeded()
  const root = briefed(`## Vendored\n\n${ranged('2-3')}\n\n`)
  const { asked, read } = upstream()
  expect(vendored(db, root, 7, read)).toBeNull()
  const want = LINES.slice(1, 3).join('\n')
  expect(readFileSync(join(srcDir(root, 7), 'big.json'), 'utf8')).toBe(want)
  expect(asked).toEqual([['api', at('big.json')], ['api', blobAt(BIG_SHA)]])
  expect(rows(db)).toMatchObject([{ outcome: 'pass',
    message: `caliperforge/sky-schema@${PIN} big.json lines 2-3 ${String(Buffer.byteLength(want))} bytes sha256 ${hex(want)}` }])
})

test.each([
  ['5-2', '5-2 is not <from>-<to> with 1 <= from <= to', 0],
  [`2-${String(LINES.length + 1)}`, `the file has ${String(LINES.length)} lines`, 2],
])('vendored lines %s are held with the reader message', (lines, why, reads) => {
  const db = seeded()
  const root = briefed(`## Vendored\n\n${ranged(lines)}\n\n`)
  const { asked, read } = upstream()
  expect(vendored(db, root, 7, read)).toMatchObject({ outcome: 'needs_coo', note: `vendor: ${ranged(lines)}: ${why}` })
  expect(asked).toHaveLength(reads)
  expect(readdirSync(srcDir(root, 7))).toEqual([])
})

afterEach(() => { vi.unstubAllEnvs() })

const LOG = Buffer.from('\x1b[32mok\x1b[0m\n')

function worked(): string {
  const home = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', home)
  mkdirSync(join(home, 'cf_work/2519/dir'), { recursive: true })
  writeFileSync(join(home, 'cf_work/2519/medusa.log'), LOG)
  symlinkSync(join(home, 'cf_work/2519/medusa.log'), join(home, 'cf_work/2519/link.log'))
  for (const [rel, bytes] of TREE) {
    mkdirSync(join(home, 'cf_work/2519/tree', rel, '..'), { recursive: true })
    writeFileSync(join(home, 'cf_work/2519/tree', rel), bytes)
  }
  mkdirSync(join(home, 'cf_work/2519/linked'))
  symlinkSync(join(home, 'cf_work/2519/medusa.log'), join(home, 'cf_work/2519/linked/medusa.log'))
  mkdirSync(join(home, 'cf_work/2519/cloned/.git'), { recursive: true })
  writeFileSync(join(home, 'cf_work/2519/cloned/.git/HEAD'), 'ref: refs/heads/main\n')
  return home
}

const TREE: [string, Buffer][] = [['.github/x.yml', Buffer.from('on: push\n')], ['LICENSE', Buffer.from('MIT\n')],
  ['src/a.so', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0xff, 0xfe, 0x00])]]

const local = (source: string, path = 'test/fixture/mini/medusa.log'): string => `- \`${path}\` — ${source}`

test.each(['~', 'HOME'])('a cf_work row spelled from %s lands its exact bytes', (spelled) => {
  const db = seeded()
  const home = worked()
  const root = briefed(`## Vendored\n\n${local(`${spelled === '~' ? '~' : home}/cf_work/2519/medusa.log`)}\n\n`)
  const { asked, read } = upstream()
  expect(vendored(db, root, 7, read)).toBeNull()
  expect(readFileSync(join(srcDir(root, 7), 'test/fixture/mini/medusa.log'))).toEqual(LOG)
  expect(asked).toEqual([])
})

test('a cf_work folder lands every file byte for byte, twice', () => {
  const db = seeded()
  worked()
  const root = briefed(`## Vendored\n\n${local('~/cf_work/2519/tree', 'v')}\n\n`)
  const { asked, read } = upstream()
  for (let run = 0; run < 2; run++) {
    expect(vendored(db, root, 7, read)).toBeNull()
    expect(readdirSync(join(srcDir(root, 7), 'v'), { recursive: true }).sort()).toEqual(['.github', '.github/x.yml', 'LICENSE', 'src', 'src/a.so'])
    for (const [rel, bytes] of TREE) expect(readFileSync(join(srcDir(root, 7), 'v', rel))).toEqual(bytes)
  }
  expect(asked).toEqual([])
})

test('a brief with no Vendored section reads and writes nothing', () => {
  const db = seeded()
  const root = briefed('')
  const { asked, read } = upstream()
  expect(vendored(db, root, 7, read)).toBeNull()
  expect(asked).toEqual([])
  expect(readdirSync(srcDir(root, 7))).toEqual([])
})

test.each([
  `- \`a.json\` — github.com/caliperforge/sky-schema@main schema/object.json`,
  `- \`a.json\` — gitlab.com/caliperforge/sky-schema@${PIN} schema/object.json`,
  `- \`../x.json\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`,
  `- \`/etc/x\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`,
  `- \`a.json\` — github.com/caliperforge/sky-schema@${PIN} schema`,
  `- \`a.json\` — github.com/caliperforge/sky-schema@${PIN} odd.json`,
  `- \`a.json\` — github.com/caliperforge/sky-schema@${PIN} lost.json`,
  `- \`a.json\` — github.com/caliperforge/sky-schema@${PIN} big.json lines 5-2`,
  `- \`a.json\` — github.com/caliperforge/sky-schema@${PIN} gone.json`,
  '- `a.json` from sky-schema',
  `- \`.git/config\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`,
  `- \`lib\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`,
  `- \`a.ts/x.json\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`,
  GOOD,
  local('~/cf_work', 'x.log'),
  local('~/cf_work/../x', 'x.log'),
  local('/tmp/x', 'x.log'),
  local('~/cf_work/2519/dir', 'x.log'),
  local('~/cf_work/2519/gone.log', 'x.log'),
  local('~/cf_work/2519/link.log', 'x.log'),
  local('~/cf_work/2519/medusa.log', '../x'),
  local('~/cf_work/2519/medusa.log', '/etc/x'),
  local('~/cf_work/2519/medusa.log', '.git/config'),
  local('~/cf_work/2519/medusa.log', 'test/fixture'),
  local('~/cf_work/2519/linked', 'v'),
  local('~/cf_work/2519/cloned', 'v'),
  local('~/cf_work/2519/dir', 'v'),
  local('~/cf_work/2519/tree', 'a.ts'),
  local('~/cf_work/2519/tree', 'test/fixture'),
])('%s is held for the COO with no file written', (row) => {
  const db = seeded()
  worked()
  const root = briefed(`## Vendored\n\n${GOOD}\n${local('~/cf_work/2519/medusa.log')}\n${row}\n\n`)
  mkdirSync(join(srcDir(root, 7), 'lib'))
  writeFileSync(join(srcDir(root, 7), 'a.ts'), '')
  const { read } = upstream()
  const held = vendored(db, root, 7, read)
  expect(held).toMatchObject({ outcome: 'needs_coo', spans: [row] })
  expect(held?.note.startsWith(`vendor: ${row}: `)).toBe(true)
  expect(planEvents(db, 7).filter((e) => e.kind === 'vendor')).toMatchObject([{ actor: 'machine', outcome: 'needs_coo' }])
  expect(readdirSync(srcDir(root, 7), { recursive: true }).sort()).toEqual(['a.ts', 'lib'])
})

test.each([
  [`- \`lib\` — github.com/caliperforge/sky-schema@${PIN} schema/object.json`, 'lib'],
  [`- \`a.json\` — github.com/caliperforge/sky-schema@${PIN} schema`, 'schema'],
])('%s is refused as a folder', (row, folder) => {
  const db = seeded()
  const root = briefed(`## Vendored\n\n${row}\n\n`)
  mkdirSync(join(srcDir(root, 7), 'lib'))
  const { read } = upstream()
  expect(vendored(db, root, 7, read)?.note).toBe(`vendor: ${row}: ${folder} is a folder; list each file, not the folder`)
})
