import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { dropPlan } from '../../store/plans.ts'
import { at } from '../../templates/pr-path.ts'
import { dropped } from '../dropped.ts'
import { tick } from '../index.ts'
import { committed, git, srcDir } from '../workspace.ts'
import { CARRIED, dropping, internalPlan, ours, plan, stub, world } from './world.ts'

const PATHS = ['pkg.egg-info/PKG-INFO', 'src/hello.ts', 'src/made.ts']

test('a staged path off base is unstaged; the rest go as before',async () => {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, 2)
  for (let n = 0; n < 2; n += 1) await tick(w.db, w.root, stub(CARRIED))
  const src = srcDir(w.root, 2)
  mkdirSync(join(src, 'pkg.egg-info'))
  writeFileSync(join(src, 'pkg.egg-info/PKG-INFO'), 'Name: pkg\n')
  git(src, ['add', '--', 'pkg.egg-info/PKG-INFO'])
  writeFileSync(join(src, 'src/made.ts'), 'export const made = 1\n')
  expect(dropped(w.db, w.root, plan(w.db, 2), at(2, 'typescript'), dropping(PATHS))).toBe(null)
  for (const path of PATHS) expect(existsSync(join(src, path)), path).toBe(false)
  const index = git(src, ['ls-files'])
  expect(index).not.toContain('pkg.egg-info/PKG-INFO')
  expect(index).not.toContain('src/made.ts')
  committed(w.root, 2)
  const head = git(src, ['show', '--name-status', '--format=', 'HEAD'])
  expect(head).toContain('D\tsrc/hello.ts')
  expect(head).not.toContain('pkg.egg-info')
})
