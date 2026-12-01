import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { fresh } from '../../checks/sqlite.ts'
import { postOf, proofed } from '../../store/desk.ts'
import { ofKind } from '../../store/events.ts'
import type { Db } from '../../store/index.ts'
import { set } from '../../store/lanes.ts'
import { render, ripe } from '../site.ts'
import { git } from '../workspace.ts'

const POST05 = '05_jito-tippayment-and-ai-invariant-suggester-live.html'

test('render D3: an index with no card throws and writes nothing', () => {
  const blog = join(mkdtempSync(join(tmpdir(), 'cf-site-')), 'blog')
  mkdirSync(blog)
  writeFileSync(join(blog, POST05), '<html><head><title>x</title></head><body><h1>x</h1><article>x</article></body></html>')
  writeFileSync(join(blog, 'index.html'), '<main>\n</main>')
  const post = { title: 'A post', dek: 'd', body: 'One.', work_date: '2026-10-01', written_date: '2026-10-02' }
  expect(() => render(join(blog, '..'), post)).toThrow('blog/index.html has no cf-blog-card')
  expect(readdirSync(blog).sort()).toEqual([POST05, 'index.html'])
  expect(readFileSync(join(blog, 'index.html'), 'utf8')).toBe('<main>\n</main>')
})

test('render D1: a post links /site.css after /caliper.css', () => {
  const blog = join(mkdtempSync(join(tmpdir(), 'cf-site-')), 'blog')
  mkdirSync(blog)
  writeFileSync(join(blog, POST05), '<html><head><title>x</title>\n<link rel="stylesheet" href="/caliper.css">\n</head><body><h1>x</h1><article>x</article></body></html>')
  writeFileSync(join(blog, 'index.html'), '<main>\n<article class="cf-blog-card">x</article>\n</main>')
  const post = { title: 'A post', dek: 'd', body: 'One.', work_date: '2026-10-01', written_date: '2026-10-02' }
  const page = readFileSync(join(blog, `${render(join(blog, '..'), post)}.html`), 'utf8')
  expect(page).toContain('<link rel="stylesheet" href="/caliper.css">\n<link rel="stylesheet" href="/site.css">')
  expect(page.split('/site.css')).toHaveLength(2)
})

test('render D2: a shell already linking /site.css keeps one', () => {
  const blog = join(mkdtempSync(join(tmpdir(), 'cf-site-')), 'blog')
  mkdirSync(blog)
  writeFileSync(join(blog, POST05), '<html><head><title>x</title>\n<link rel="stylesheet" href="/caliper.css">\n<link rel="stylesheet" href="/site.css">\n</head><body><h1>x</h1><article>x</article></body></html>')
  writeFileSync(join(blog, 'index.html'), '<main>\n<article class="cf-blog-card">x</article>\n</main>')
  const post = { title: 'A post', dek: 'd', body: 'One.', work_date: '2026-10-01', written_date: '2026-10-02' }
  const page = readFileSync(join(blog, `${render(join(blog, '..'), post)}.html`), 'utf8')
  expect(page.split('/site.css')).toHaveLength(2)
})

function rendered(template: string, body = 'One.'): { page: string; index: string } {
  const blog = join(mkdtempSync(join(tmpdir(), 'cf-site-')), 'blog')
  mkdirSync(blog)
  writeFileSync(join(blog, POST05), template)
  writeFileSync(join(blog, 'index.html'), '<main>\n<article class="cf-blog-card">x</article>\n</main>')
  const name = render(join(blog, '..'), { title: 'A post', dek: 'd', body, work_date: '2026-10-01', written_date: '2026-10-02' })
  return { page: readFileSync(join(blog, `${name}.html`), 'utf8'), index: readFileSync(join(blog, 'index.html'), 'utf8') }
}

const SHELL = '<html><head><title>x</title></head><body><h1>x</h1><article>x</article></body></html>'

test('a post opens with the post-head and no dateline', () => {
  const { page } = rendered(SHELL)
  expect(page).toContain('<header class="post-head">\n<p class="eyebrow"><a href="/blog/">The log</a> · 1 October 2026</p>\n' +
    '<h1>A post</h1>\n<p class="post-lede">d</p>\n</header>')
  expect(page).not.toContain('class="dateline"')
  expect(page).not.toContain('written up')
})

test('citation tags are stripped and the card leads the index', () => {
  const { page, index } = rendered(SHELL, 'One job landed. [landed:12]\n\nOne refused. [refusal:34]')
  expect(page).toContain('<p>One job landed.</p>\n<p>One refused.</p>')
  expect(page).not.toMatch(/\[(landed|refusal):/)
  expect(index).toBe('<main>\n<article class="cf-blog-card">\n<p class="dateline">1 October 2026</p>\n' +
    '<h2><a href="06_a-post.html">A post</a></h2>\n<p class="summary">d</p>\n</article>\n<article class="cf-blog-card">x</article>\n</main>')
})

test('a template already in post-head shape yields one head', () => {
  const { page } = rendered('<html><head><title>x</title></head><body><article><header class="post-head">\n' +
    '<p class="eyebrow">old</p>\n<h1>x</h1>\n</header>\n<p>x</p></article></body></html>')
  for (const part of ['post-head', 'class="eyebrow"', '<h1']) expect(page.split(part)).toHaveLength(2)
})

const WEEKLY = { kind: 'weekly', title: 'The week', dek: 'Jobs & fixes on 12 October. The fence held.', body: 'One.', work_date: '2026-10-12',
  written_date: '2026-10-19' }

function weekly(index: string): string {
  const site = mkdtempSync(join(tmpdir(), 'cf-site-'))
  mkdirSync(join(site, 'blog'))
  mkdirSync(join(site, 'data'))
  writeFileSync(join(site, 'blog', POST05), '<html><head><title>x</title></head><body><h1>x</h1><article>x</article></body></html>')
  writeFileSync(join(site, 'blog', 'index.html'), index)
  writeFileSync(join(site, 'data', 'loop_counts.json'), '[{"day": "2026-10-12", "landed": 3}]')
  return site
}

const ARC = (dateline: string): string => `<article class="cf-arc-card">\n<p class="dateline">${dateline}</p>\n` +
  '<h2><a href="06_the-week.html">The week</a></h2>\n<p class="summary">Jobs &amp; fixes on 12 October. The fence held.</p>\n</article>\n'

test('weekly D1: the arc card goes before the first arc card', () => {
  const site = weekly('<main>\n<article class="cf-blog-card">x</article>\n<section class="log-arcs">\n<h2>Arcs</h2>\n' +
    '<article class="cf-arc-card">old</article>\n</section>\n</main>')
  expect(render(site, WEEKLY)).toBe('06_the-week')
  expect(readdirSync(join(site, 'blog')).sort()).toEqual([POST05, '06_the-week.html', 'index.html'])
  expect(readFileSync(join(site, 'blog', 'index.html'), 'utf8')).toBe('<main>\n<article class="cf-blog-card">\n' +
    '<p class="dateline">12 October 2026</p>\n<h2><a href="06_the-week.html">The week</a></h2>\n' +
    '<p class="summary">Jobs &amp; fixes on 12 October. The fence held.</p>\n</article>\n<article class="cf-blog-card">x</article>\n' +
    `<section class="log-arcs">\n<h2>Arcs</h2>\n${ARC('Weekly arc · 12 to 18 October 2026')}<article class="cf-arc-card">old</article>\n</section>\n</main>`)
})

test('weekly D2: an empty log-arcs takes the card before its close', () => {
  const site = weekly('<main>\n<article class="cf-blog-card">x</article>\n<section class="log-arcs">\n<h2>Arcs</h2>\n</section>\n</main>')
  render(site, WEEKLY)
  expect(readFileSync(join(site, 'blog', 'index.html'), 'utf8'))
    .toContain(`<section class="log-arcs">\n<h2>Arcs</h2>\n${ARC('Weekly arc · 12 to 18 October 2026')}</section>\n</main>`)
})

test('weekly D3: no log-arcs section throws and writes nothing', () => {
  const index = '<main>\n<article class="cf-blog-card">x</article>\n</main>'
  const site = weekly(index)
  expect(() => render(site, WEEKLY)).toThrow('blog/index.html has no section.log-arcs')
  expect(readdirSync(join(site, 'blog')).sort()).toEqual([POST05, 'index.html'])
  expect(readFileSync(join(site, 'blog', 'index.html'), 'utf8')).toBe(index)
})

test('weekly D4: a dek number missing from data/ throws', () => {
  const index = '<main>\n<article class="cf-blog-card">x</article>\n<section class="log-arcs">\n</section>\n</main>'
  const site = weekly(index)
  expect(() => render(site, { ...WEEKLY, dek: '7 jobs landed. The fence held.' })).toThrow('weekly summary holds 7, not in data/*.json')
  expect(readdirSync(join(site, 'blog')).sort()).toEqual([POST05, 'index.html'])
  expect(readFileSync(join(site, 'blog', 'index.html'), 'utf8')).toBe(index)
})

test('weekly D5: a week across two months names both months', () => {
  const site = weekly('<main>\n<article class="cf-blog-card">x</article>\n<section class="log-arcs">\n</section>\n</main>')
  render(site, { ...WEEKLY, work_date: '2026-09-28' })
  expect(readFileSync(join(site, 'blog', 'index.html'), 'utf8')).toContain(ARC('Weekly arc · 28 September to 4 October 2026'))
})

const SITE = { [`blog/${POST05}`]: '<html><head><title>x</title></head><body><h1>x</h1><article>x</article></body></html>',
  'blog/index.html': '<main>\n<article class="cf-blog-card">\n<h2><a href="05_x.html">Old</a></h2>\n</article>\n</main>' }

const DAILY = { id: 1, kind: 'daily', dest: 'site', title: 'The day', dek: 'd', body: 'One job landed.', sources: '[]', checks: '[]',
  work_date: '2026-10-01', written_date: '2026-10-02' } as const

const later = (hours: number): Date => new Date(Date.now() + hours * 3_600_000)

function cloned(origin: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cf-site-'))
  git(dir, ['clone', origin, '.'])
  git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
  for (const pair of [['user.name', 'cf'], ['user.email', 'cf@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', ...pair])
  return dir
}

function sited(): { db: Db; dir: string; other: string } {
  const origin = mkdtempSync(join(tmpdir(), 'cf-origin-'))
  git(origin, ['init', '--bare', '-b', 'main'])
  const dir = cloned(origin)
  mkdirSync(join(dir, 'blog'))
  for (const [path, text] of Object.entries(SITE)) writeFileSync(join(dir, path), text)
  git(dir, ['add', '.'])
  git(dir, ['commit', '-m', 'seed'])
  git(dir, ['push', '-u', 'origin', 'main'])
  const db = fresh(join(import.meta.dirname, '../../schema'))
  set(db, 'comms.site_dir', dir, 'ceo', '2026-10-04')
  proofed(db, DAILY)
  return { db, dir, other: cloned(origin) }
}

function moved(other: string, path: string, text: string): void {
  writeFileSync(join(other, path), text)
  git(other, ['add', path])
  git(other, ['commit', '-m', 'theirs'])
  git(other, ['push'])
}

const head = (dir: string): string => git(dir, ['rev-parse', 'HEAD']).trim()

const remote = (dir: string): string => git(dir, ['ls-remote', 'origin', 'main']).split('\t')[0] ?? ''

test('ripe D1: a moved origin is merged before the push', () => {
  const { db, dir, other } = sited()
  moved(other, 'README.md', 'site\n')
  ripe(db, later(25))
  expect(remote(dir)).toBe(head(dir))
  expect(git(dir, ['log', '-1', '--format=%P']).trim().split(' ')).toHaveLength(2)
  expect(postOf(db, 1)).toMatchObject({ status: 'published' })
  expect(ofKind(db, 'site_push')).toMatchObject([{ actor: 'tick', outcome: 'pass', message: '1 post(s)' }])
})

test('ripe D3: a conflicting origin aborts and asks the coo', () => {
  const { db, dir, other } = sited()
  moved(other, 'blog/index.html', SITE['blog/index.html'].replace('cf-blog-card">', 'cf-blog-card" id="top">'))
  ripe(db, later(25))
  expect(git(dir, ['status', '--porcelain'])).toBe('')
  const events = ofKind(db, 'site_push')
  expect(events).toMatchObject([{ outcome: 'needs_coo' }])
  expect(events[0]?.message).toContain('blog/index.html')
  expect(postOf(db, 1)).toMatchObject({ status: 'proof' })
})

test('ripe D4: a failing push is logged once per spell', () => {
  const { db, dir } = sited()
  git(dir, ['remote', 'set-url', 'origin', join(dir, 'missing')])
  const start = later(25)
  for (let i = 0; i < 10; i++) ripe(db, new Date(start.getTime() + i * 60_000))
  expect(ofKind(db, 'site_push')).toMatchObject([{ outcome: 'refuse' }])
  ripe(db, new Date(start.getTime() + 25 * 3_600_000))
  expect(ofKind(db, 'site_push').map((e) => e.outcome)).toEqual(['refuse', 'refuse'])
})

test('push D1: a checkout merges its own upstream, then pushes', () => {
  const { db, dir, other } = sited()
  git(dir, ['remote', 'rename', 'origin', 'site'])
  moved(other, 'README.md', 'site\n')
  ripe(db, later(25))
  expect(git(dir, ['ls-remote', 'site', 'main']).split('\t')[0]).toBe(head(dir))
  expect(git(dir, ['log', '-1', '--format=%P']).trim().split(' ')).toHaveLength(2)
  expect(ofKind(db, 'site_push')).toMatchObject([{ outcome: 'pass' }])
})

test("push D2: a refused push logs git's reason", () => {
  const { db, dir, other } = sited()
  const elsewhere = mkdtempSync(join(tmpdir(), 'cf-elsewhere-'))
  git(elsewhere, ['init', '--bare', '-b', 'main'])
  writeFileSync(join(other, 'README.md'), 'elsewhere\n')
  git(other, ['add', 'README.md'])
  git(other, ['commit', '-m', 'elsewhere'])
  git(other, ['push', elsewhere, 'HEAD:main'])
  git(dir, ['config', 'remote.origin.pushurl', elsewhere])
  ripe(db, later(25))
  const events = ofKind(db, 'site_push')
  expect(events).toMatchObject([{ outcome: 'refuse' }])
  expect(events[0]?.message).toContain('[rejected]')
  expect(events[0]?.message).not.toContain('Command failed')
})

test('push D3: a checkout off main asks the coo once', () => {
  const { db, dir } = sited()
  git(dir, ['checkout', '-b', 'redesign-2026-10'])
  const [pushed, at] = [remote(dir), head(dir)]
  const start = later(25)
  ripe(db, start)
  ripe(db, new Date(start.getTime() + 60_000))
  expect(ofKind(db, 'site_push')).toMatchObject([{ outcome: 'needs_coo', message: 'site checkout is on redesign-2026-10, not main' }])
  expect([remote(dir), head(dir)]).toEqual([pushed, at])
  expect(postOf(db, 1)).toMatchObject({ status: 'proof', url: null })
})
