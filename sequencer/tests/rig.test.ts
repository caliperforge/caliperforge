import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { rig, rigged } from '../../templates/rig.ts'
import { headSha, put } from '../workspace.ts'
import { git } from './bases.ts'
import { plan, world, type World } from './world.ts'

const RIGGED = '# The cap\n\n**Question:** what is the cap?\n**Would be wrong if:** a page names another cap\n**Done when:** a quote names it\n'
  + '**Measure:** time the cold start of caliperforge/fuzz-rig\n'

const LOCK = { name: 'fuzz-rig', version: '0.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'fuzz-rig', version: '0.0.0' } } }

const FILES = { 'job5/job.log': 'walled\n', 'job5/runs/x.cli.log': 'run 1\n', '.cf/measure/job5.sh': 'npm run cold\n' }

afterEach(() => {
  vi.unstubAllEnvs()
})

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-home-'))
  vi.stubEnv('HOME', dir)
  return dir
}

const committed = (cwd: string): string => {
  git(cwd, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'c'])
  return headSha(cwd)
}

/** `remotes/caliperforge/fuzz-rig` on `main`, with a lockfile; its sha. */
const fuzzRig = (w: World): string => {
  const dir = join(w.root, 'remotes/caliperforge/fuzz-rig')
  mkdirSync(dir, { recursive: true })
  git(dir, ['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fuzz-rig', version: '0.0.0' }))
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(LOCK))
  git(dir, ['add', '.'])
  return committed(dir)
}

/** A commit adding `name` on the remote's main; its sha. */
const newer = (w: World, name: string): string => {
  const remote = join(w.root, 'remotes/caliperforge/fuzz-rig')
  writeFileSync(join(remote, name), '')
  git(remote, ['add', '.'])
  return committed(remote)
}

const dead = (): number => spawnSync('true').pid

/** The checkout cut in `dir`, then job5's files and a job.json naming job5 written into it; the checkout's sha. */
const jobbed = (w: World, dir: string): string => {
  const sha = fuzzRig(w)
  expect(rigged(w.root, 1)).toBeNull()
  mkdirSync(join(dir, 'job5/runs'), { recursive: true })
  mkdirSync(join(dir, '.cf/measure'), { recursive: true })
  for (const [path, text] of Object.entries(FILES)) writeFileSync(join(dir, path), text)
  put(w.root, 1, 'job.json', JSON.stringify({ out: join(dir, 'job5'), pid: dead() }))
  return sha
}

const unchanged = (dir: string): void => {
  for (const [path, text] of Object.entries(FILES)) expect(readFileSync(join(dir, path), 'utf8')).toBe(text)
}

test("a job's output stays and the checkout goes to rig/", () => {
  const dir = join(home(), 'cf_work/measure/1')
  const w = world()
  const sha = jobbed(w, dir)
  const main = newer(w, 'a.txt')
  expect(rigged(w.root, 1)).toBeNull()
  unchanged(dir)
  expect(headSha(dir)).toBe(sha)
  expect(headSha(join(dir, 'rig'))).toBe(main)
  expect(rig(RIGGED, plan(w.db, 1))).toBe(join(dir, 'rig'))
})

test('a second rigged() recuts only rig/', () => {
  const dir = join(home(), 'cf_work/measure/1')
  const w = world()
  const sha = jobbed(w, dir)
  expect(rigged(w.root, 1)).toBeNull()
  writeFileSync(join(dir, 'rig/stray.txt'), '')
  const main = newer(w, 'b.txt')
  expect(rigged(w.root, 1)).toBeNull()
  expect(headSha(join(dir, 'rig'))).toBe(main)
  expect(existsSync(join(dir, 'rig/stray.txt'))).toBe(false)
  expect(headSha(dir)).toBe(sha)
  unchanged(dir)
})

test('a job.log job.json does not name keeps the folder', () => {
  const at = home()
  const dir = join(at, 'cf_work/measure/1')
  const w = world()
  const sha = fuzzRig(w)
  expect(rigged(w.root, 1)).toBeNull()
  mkdirSync(join(dir, 'job3'))
  writeFileSync(join(dir, 'job3/job.log'), 'score 3\n')
  put(w.root, 1, 'job.json', JSON.stringify({ out: join(at, 'cf_work/out-1'), pid: dead() }))
  expect(rigged(w.root, 1)).toBeNull()
  expect(readFileSync(join(dir, 'job3/job.log'), 'utf8')).toBe('score 3\n')
  expect(headSha(dir)).toBe(sha)
  expect(rig(RIGGED, plan(w.db, 1))).toBe(join(dir, 'rig'))
})

test('a live job keeps the folder', () => {
  const at = home()
  const dir = join(at, 'cf_work/measure/1')
  const w = world()
  fuzzRig(w)
  expect(rigged(w.root, 1)).toBeNull()
  writeFileSync(join(dir, 'stray.txt'), '')
  const live = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
  try {
    put(w.root, 1, 'job.json', JSON.stringify({ out: join(at, 'cf_work/out-1'), pid: live.pid }))
    expect(rigged(w.root, 1)).toBeNull()
  } finally {
    live.kill()
  }
  expect(existsSync(join(dir, 'stray.txt'))).toBe(true)
  expect(rig(RIGGED, plan(w.db, 1))).toBe(join(dir, 'rig'))
})

test('a folder with no job is recut in place', () => {
  const dir = join(home(), 'cf_work/measure/1')
  const w = world()
  fuzzRig(w)
  expect(rigged(w.root, 1)).toBeNull()
  writeFileSync(join(dir, 'stray.txt'), '')
  const main = newer(w, 'a.txt')
  expect(rigged(w.root, 1)).toBeNull()
  expect(existsSync(join(dir, 'stray.txt'))).toBe(false)
  expect(existsSync(join(dir, 'rig'))).toBe(false)
  expect(headSha(dir)).toBe(main)
  expect(rig(RIGGED, plan(w.db, 1))).toBe(dir)
})

test('a failed clone leaves the job folders as they were', () => {
  const dir = join(home(), 'cf_work/measure/1')
  const w = world()
  mkdirSync(join(dir, 'job5'), { recursive: true })
  writeFileSync(join(dir, 'job5/job.log'), 'score 41\n')
  expect(rigged(w.root, 1)).toMatch(/^git clone exited 128: /)
  expect(readdirSync(join(dir, 'job5'))).toEqual(['job.log'])
  expect(readFileSync(join(dir, 'job5/job.log'), 'utf8')).toBe('score 41\n')
})
