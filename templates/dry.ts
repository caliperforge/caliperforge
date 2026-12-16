import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { firstLine } from '../sequencer/unpolled.ts'
import { get, maybe, planDir } from '../sequencer/workspace.ts'
import { logged } from '../store/events.ts'
import type { Db } from '../store/index.ts'
import { planById } from '../store/plans.ts'
import { quieted } from './balances.ts'
import { unproven } from './bench.ts'
import { critic } from './critic.ts'
import { compiled, extract } from './extract.ts'
import { fixed, graded, type Phase, type Touched } from './graded.ts'
import { handoff, ranged, type Refused } from './handoff.ts'
import { drawn, suited } from './map.ts'
import { duplicated, planned } from './plan.ts'
import { held, readings, sampled, trackers } from './probes.ts'
import { type Item, met, misread, type ProbeReadings, reach, unlocated, unmet, written } from './reach.ts'
import { rebased } from './rebased.ts'
import { callee, rows } from './slices.ts'
import { smoke, unrun } from './smoke.ts'
import { planted } from './rooted.ts'
import { harnessed, misaimed, probed, suite } from './suite.ts'

const META = 'test/fizz/fizz_data'

const KEPT = ['handoff', 'entry-point-selection.json']

const BUILT = ['out', 'cache']

const ENTRY = 'Selected entry points '

const UNBUILT: Refused[] = [{ rule: 'reach.unbuilt', note: 'coverage: no out/ to read the suite from; forge did not finish building it' }]

type Row = [phase: string, check: string, result: () => string]

interface Copy { db: Db; plan: number; dir: string; skill: string; fizz: string; handoffs: string; map: string; scored: string | null; fix: () => Touched | string }

const read = (path: string): string => existsSync(path) ? readFileSync(path, 'utf8') : ''

const guarded = ({ db, plan, dir }: Copy, needs: string[], run: () => string) => (): string => {
  const missing = needs.find((path) => !existsSync(path))
  if (missing !== undefined) return `cannot run: needs ${relative(dir, missing)}`
  try {
    return run()
  } catch (error) {
    logged(db, { plan, kind: 'swallowed', actor: 'bench', outcome: 'pass', message: firstLine(error), pointer: null, run: null })
    return `refuse throw | ${firstLine(error)}`
  }
}

const checked = (at: Copy, needs: string[], run: () => Refused[]): (() => string) => guarded(at, needs, () => {
  const refused = run()
  return refused.length === 0 ? 'pass' : `refuse ${[...new Set(refused.map((r) => r.rule))].join(', ')} | ${[...new Set(refused.map((r) => r.note))].join('; ')}`
})

const grade = (at: Copy, phase: string, kind: Phase, needs: string[]): Row => [phase, 'grade', guarded(at, needs, () => {
  const t = at.fix()
  return typeof t === 'string' ? t : graded(kind, at.dir, t)
})]

const handed = (at: Copy, phase: string): Row => {
  const path = join(at.handoffs, `${phase}.md`)
  return [phase, 'handoff', checked(at, [path], () => handoff(at.skill, phase, read(path)))]
}

function context(at: Copy): Row[] {
  const { dir, handoffs, map } = at
  const selection = join(handoffs, '../entry-point-selection.json')
  return [handed(at, 'context'), ['context', 'ast', checked(at, [], () => compiled(dir))], grade(at, 'context', 'context', []), ['context', 'map', checked(at, [selection], () => {
    const extracted = extract(dir)
    const text = drawn(extracted, readFileSync(selection, 'utf8'), read(map))
    writeFileSync(map, text)
    return ranged(dir, text, extracted)
  })]]
}

function scaffold(at: Copy): Row[] {
  const { dir, fizz, handoffs, map } = at
  return [handed(at, 'scaffold'), ['scaffold', 'ast', checked(at, [], () => compiled(dir, 'scaffold'))],
    ['scaffold', 'layer', () => 'cannot run: needs the map as the phase found it'],
    ['scaffold', 'suite', checked(at, [], () => {
      const found = suite(dir)
      writeFileSync(map, suited(found, read(map)))
      const lost = misaimed(found, read(map), read(join(handoffs, '../corpus_medusa/coverage/lcov.info')))
      return lost.length > 0 ? lost : [...harnessed(found, read(map)), ...probed(found, read(map))]
    })],
    grade(at, 'scaffold', 'suite', [join(dir, 'test/fizz/handlers'), join(dir, 'test/fizz/Properties.sol')]),
    ['scaffold', 'smoke', () => {
      let note = null as string | null
      const row = checked(at, [], () => {
        const got = smoke(dir, fizz, META, read(map))
        if ('rule' in got) return [got]
        note = got.cache === null ? got.note : `slither cache ${got.cache}`
        return unrun(read(map), got.results)
      })()
      return note === null ? row : `${row} | ${note}`
    }],
    ['scaffold', 'critic.stand_in', checked(at, [], () => critic(join(fizz, 'references/critic-pass.md'), dir, 'critic.stand_in'))]]
}

const built = (dir: string, run: () => Refused[]) => (): Refused[] => existsSync(join(dir, 'out')) ? run() : UNBUILT

function reaching(at: Copy, name: string, corpus: string, probing: () => ProbeReadings): [reach: Row, boundary: Row] {
  const { dir, handoffs, map } = at
  const [lcov, report] = [join(corpus, 'coverage/lcov.info'), join(corpus, 'coverage/revert_report.json')]
  const needs = [lcov, report, join(handoffs, '../corpus_medusa/call_sequences')]
  let items: Item[] | undefined
  const reached = (): Item[] => items ??= reach(dir, read(map), lcov, report, probing())
  return [['coverage', `reach ${name}`, checked(at, needs, built(dir, () => {
    writeFileSync(map, written(read(map), reached()))
    return [...unlocated(reached()), ...misread(reached()), ...unmet(read(map), reached()).map((i) => ({ rule: 'reach.unmet', note: i.note }))]
  }))],
  ['coverage', `boundary ${name}`, checked(at, needs, built(dir, () => [...unlocated(reached()), ...misread(reached()),
    ...met(read(map), reached()).reasons.map((note) => ({ rule: 'reach.boundary', note }))]))]]
}

function coverage(at: Copy): Row[] {
  const { db, plan, dir, handoffs } = at
  const corpus = join(handoffs, '../corpus_medusa')
  let probes: ProbeReadings | undefined
  const probing = (): ProbeReadings => probes ??= readings(suite(dir).probes, trackers(dir, corpus))
  const sampling = (on: string) => (): ProbeReadings => ({ ...probing(), held: held(dir, suite(dir).probes, sampled(db, plan, dir, 'test/fizz', on)) })
  const scored = at.scored === null ? [] : reaching(at, 'scored', at.scored, sampling(at.scored))
  return [handed(at, 'coverage'), ['coverage', 'probe readings', checked(at, [join(corpus, 'call_sequences')], built(dir, () => { probing(); return [] }))],
    ...scored, ...reaching(at, 'smoke', corpus, sampling(corpus)), grade(at, 'coverage', 'coverage', [join(handoffs, 'coverage.md'), join(corpus, 'coverage/lcov.info')])]
}

function invariants(at: Copy): Row[] {
  const { dir, fizz, handoffs, map } = at
  const [plan, reports] = [join(handoffs, 'plan.md'), join(handoffs, '../reports')]
  const [global, specific] = [join(reports, 'invariants-global-property-implementer.md'), join(reports, 'invariants-specific-property-implementer.md')]
  return [handed(at, 'invariants'), ['invariants', 'ast', checked(at, [], () => compiled(dir, 'invariants'))], ['invariants', 'plan', checked(at, [plan], () => {
    const found = suite(dir)
    const unreached = (rows(read(map)).get('Reach') ?? []).filter((r) => r.name.startsWith(ENTRY) && r.cells.get('met') === 'no').map((r) => callee(r.name.slice(ENTRY.length)))
    return planned(read(plan), read(map), [...found.trackers, ...found.handlers].map((t) => t.name), unreached).refused
  })],
  ['invariants', 'duplicate', checked(at, [global, specific], () => duplicated(read(global), read(specific)))],
  ['invariants', 'critic.share_converted', checked(at, [], () => critic(join(fizz, 'references/critic-pass.md'), dir, 'critic.share_converted'))]]
}

function counted(dir: string): Refused[] {
  const proven = unproven(join(dir, 'test/fizz'), 'dry')
  return typeof proven === 'number' ? [] : proven.spans.map((rule) => ({ rule, note: proven.note }))
}

function laid(src: string, dir: string, suites: string): void {
  const kept = join(suites, 'root')
  rmSync(join(dir, 'test/fizz'), { recursive: true, force: true })
  cpSync(suites, join(dir, 'test/fizz'), { recursive: true, filter: (from) => from !== kept })
  if (existsSync(kept)) cpSync(kept, dir, { recursive: true })
  for (const name of KEPT.filter((name) => existsSync(join(src, META, name)))) {
    rmSync(join(dir, META, name), { recursive: true, force: true })
    cpSync(join(src, META, name), join(dir, META, name), { recursive: true })
  }
}

function cleared(dir: string): void {
  for (const name of readdirSync(dir).filter((name) => !BUILT.includes(name))) rmSync(join(dir, name), { recursive: true, force: true })
}

function tabled(db: Db, root: string, plan: number, dir: string, fizz: string, scored?: string): (readonly [string, string, string])[] {
  const handoffs = join(dir, META, 'handoff')
  let t: Touched | string | undefined
  const at = { db, plan, dir, skill: join(root, 'seats/fizz_lean_generator/skill'), fizz, handoffs, map: join(handoffs, 'map.md'), scored: scored ?? null,
    fix: () => t ??= fixed(root, plan, dir) }
  return [...context(at), ...scaffold(at), ...coverage(at), ...invariants(at), ['end', 'count', checked(at, [], () => counted(dir))] satisfies Row]
    .map(([phase, check, result]) => [phase, check, result()] as const)
}

function unrooted(suites: string, dir: string): void {
  const path = join(suites, 'medusa.json')
  if (!existsSync(path)) return
  const config: unknown = JSON.parse(readFileSync(path, 'utf8'))
  rebased(config, (value) => join('test/fizz', value))
  writeFileSync(join(dir, 'medusa.json'), JSON.stringify(quieted(config), null, 2))
}

const misreads = (result: string): boolean => (/^refuse (.*?) \| /.exec(result)?.[1] ?? '').split(', ').some((rule) => rule.endsWith('.misread'))

const field = (yml: string, key: string): string | undefined => [...yml.matchAll(new RegExp(`^${key}: (.+)$`, 'gm'))].at(-1)?.[1]

/** The suites folder is the only copy left: the tick reaps `src/` from every done plan. */
export function scoredSuite(db: Db, root: string, id: number): { made: string; yml: string; target: string; generator: string; suites: string } {
  const plan = planById(db, id)
  if (plan.template !== 'bench' || plan.state !== 'done') throw new Error(`plan ${String(id)} is not a done bench plan`)
  const made = maybe(root, id, 'generate.json')
  if (made === null) throw new Error(`plan ${String(id)} has no generate.json`)
  const yml = get(root, id, 'target.yml')
  const [target, generator] = ['target', 'generator'].map((key) => field(yml, key))
  if (target === undefined || generator === undefined) throw new Error(`plan ${String(id)} has no target or generator in target.yml`)
  const suites = join(planDir(root, id), 'fuzz-bench/suites', generator, target)
  if (!existsSync(suites)) throw new Error(`plan ${String(id)} has no fuzz-bench/suites/${generator}/${target}`)
  return { made, yml, target, generator, suites }
}

export function regraded(db: Db, root: string, plan: number, fizz: string): string {
  const { suites, generator, target } = scoredSuite(db, root, plan)
  const dir = join(root, '.cf/regrade', String(plan))
  try {
    planted(root, plan, dir, { suites, target: 'fizz' })
    unrooted(suites, dir)
    const [archived, scored] = [join(suites, 'fizz_data/corpus_medusa'), join(dir, 'scored/corpus_medusa')]
    if (existsSync(archived)) cpSync(archived, scored, { recursive: true })
    const table = tabled(db, root, plan, dir, fizz, scored).map((row) => misreads(row[2]) ? [...row, 'misread'] as const : row)
    const heading = `plan ${String(plan)} regraded from fuzz-bench/suites/${generator}/${target}`
    const refused = table.some((row) => row[2].startsWith('refuse throw') || row[2].startsWith('refuse reach.unbuilt') || row.length === 4)
    logged(db, { plan, kind: 'bench.regrade', actor: 'bench', outcome: refused ? 'refuse' : 'pass', message: heading, pointer: null, run: null })
    return `${heading}\n${table.map((row) => `${row.join('\t')}\n`).join('')}`
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function dried(db: Db, root: string, plan: number, fizz: string, scored?: number): string {
  const suites = scored === undefined ? null : scoredSuite(db, root, scored).suites
  const src = [`${join(planDir(root, plan), 'src')}.stopped`, join(planDir(root, plan), 'src')].find((path) => existsSync(path))
  if (src === undefined) throw new Error(`plan ${String(plan)} has no checkout`)
  const dir = join(root, '.cf/dry', String(plan))
  mkdirSync(dir, { recursive: true })
  cleared(dir)
  try {
    cpSync(src, dir, { recursive: true, filter: (from) => !BUILT.some((name) => from === join(src, name) && existsSync(join(dir, name))) })
    if (suites !== null) laid(src, dir, suites)
    const table = tabled(db, root, plan, dir, fizz)
    const heading = scored === undefined ? `plan ${String(plan)}` : `plan ${String(plan)} with plan ${String(scored)}'s suite`
    logged(db, { plan, kind: 'bench.dry', actor: 'bench', outcome: table.some(([, , result]) => result.startsWith('refuse')) ? 'refuse' : 'pass', message: heading, pointer: null, run: null })
    return `${heading}\n${table.map((row) => `${row.join('\t')}\n`).join('')}`
  } finally {
    cleared(dir)
  }
}
