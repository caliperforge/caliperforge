import { spawnSync } from 'node:child_process'

/** The init and the pin of a gitlink the index already holds write no tracked file but the gitlink at its own path. */
export function gitlink(cwd: string, dir: string): boolean {
  const staged = spawnSync('git', ['-C', cwd, 'ls-files', '--stage', '--', dir], { encoding: 'utf8' })
  return staged.status === 0 && staged.stdout.startsWith('160000 ') && staged.stdout.endsWith(`\t${dir}\n`)
}
