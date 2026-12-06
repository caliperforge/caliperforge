import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import type { Packet } from '../../../providers/kind.ts'
import { packet } from '../../../runner/index.ts'
import { Seat, rules, seat } from '../../../runner/rules.ts'
import { dropPlan } from '../../../store/plans.ts'
import { section, shape } from '../../../sequencer/brief.ts'
import { tick } from '../../../sequencer/index.ts'
import { approve, CARRIED, internalPlan, ours, stub, world, type World } from '../../../sequencer/tests/world.ts'

const root = join(import.meta.dirname, '../../..')

const servicesOnly = (brief: string): boolean => {
  const rows = /^## Tests\n\n((?:- .*\n)+)/m.exec(brief)?.[1]?.trimEnd().split('\n') ?? []
  return rows.length > 0 && rows.every((row) => /^- AtelierTests\/\w+(Service|Model)Tests\.swift /.test(row))
}

const card = { seat: 'brief_writer', model: 'claude-opus-5-5', effort: 'high', tools: ['Read', 'Glob', 'Grep', 'Bash(cf look:*)'], write_paths: [] }

test('D4: the manifest holds cf look, and no write path', () => {
  const manifest = Seat.parse(seat(root, 'brief_writer').manifest)
  expect(manifest).toEqual(card)
  expect(packet(manifest, '', '', '', root, '', false).tools).toContain('Bash(cf look:*)')
})

test('a seat with no write path but a writing tool does not load', () => {
  expect(Seat.safeParse({ ...card, tools: ['Read', 'Write'] }).success).toBe(false)
  expect(Seat.safeParse({ ...card, tools: ['Read', 'Bash(git:*)'] }).success).toBe(false)
  expect(Seat.safeParse({ ...card, tools: ['Read', 'Write'], write_paths: ['src'] }).success).toBe(true)
})

test('the roster carries the seat and it loads as a rules row', () => {
  expect(rules(root).find((r) => r.id === 'brief_writer')).toMatchObject({ kind: 'card', path: 'rules/roster/brief_writer.yaml' })
})

test('D5: the prompt names each shape part, fence and cf look gh', () => {
  const prompt = seat(root, 'brief_writer').prompt
  for (const part of ['## Approach', '## Settled facts', '## Cases', '## Must not break', '## Files', '## Out of scope', 'outcome: unclear', 'outcome: split',
    'outcome: claimed', 'cf look gh']) {
    expect(prompt).toContain(part)
  }
})

test('D4: each split part shows after, and when to name one', () => {
  const prompt = seat(root, 'brief_writer').prompt
  const fence = /outcome: split[\s\S]*?\n---/.exec(prompt)?.[0] ?? ''
  expect(fence.match(/^ {4}after: /gm)).toHaveLength(fence.match(/^ {2}- title: /gm)?.length ?? -1)
  expect(prompt.replace(/\s+/g, ' ')).toContain(
    'Name an earlier part in `after:` only when this part reads or changes code that part adds; parts that touch different files are `after: none`.',
  )
})

test('a reference\'s input rules go to Must not break', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When the ask mirrors, ports or matches another implementation, list that implementation\'s input rules under `## Must not break`: the values it accepts, what it does with an empty input, its bounds and the errors it raises, each with its file:line.',
  )
})

test('a generated file\'s row names the workflow step writing it', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When `## Files` lists a file a workflow generates, that row names the workflow step that writes it, meaning its `.github/workflows` file and the generator line before `git diff --exit-code`, and says step 3 runs that generator and diffs the file against its output.',
  )
})

test('the prompt reads hardware lines and shapes their question', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When the ask needs a device to build or test against -- a Ledger, a phone, a USB or HID port -- read the `- hardware:` lines under `## Target check` before you write a line about that device. A device a line names is tested on its stand-in: name the stand-in and its limits under `## Approach`, and its test under **When it ends:**, `## Cases` and `## Tests`. Never write that a run on a physical device is a person\'s step. A device no line names stops the brief: close with the unclear fence, its question `hardware: <device> — <the url or path:line that needs it>`, and nothing after it.',
  )
})

test('the prompt says how to answer a last brief and question', () => {
  const prompt = seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')
  expect(prompt).toContain('When the ask carries `# Your last brief`, the refusal under it names what to fix: fix that, keep every other line, and open only the files the fix needs.')
  expect(prompt).toContain('When the ask carries `# Your last question`, its answer is at the end of the ask: re-read only the files under `# Files you opened last time` marked changed, and what the answer adds.')
  expect(prompt).toContain('When the ask carries `## Files the parent\'s brief read`, the brief of the ticket this part was split from read those files: open the ones this part touches first, and search past them only for a name they do not settle.')
})

test('every builder of a changed type or signature is listed', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When the ask changes a shared type or a function\'s signature, search the checkout for its name and list every file that builds or implements it: under `## Files`, or under `## Tests` when it is a test or fixture.',
  )
})

test('D5: the Estimate line, and a brief too big splits', () => {
  const prompt = seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')
  expect(prompt).toContain('Under `## Approach`, write one line `Estimate: <n> lines`: the lines the change adds and removes, not counting tests or generated files.')
  expect(prompt).toContain('A brief past five files besides tests, on any repository, or on someone else\'s repository past that repository\'s size limit, is refused as more than one job: answer it with the split fence.')
})

test('D4: the writer counts files before it drafts', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'Before you draft, count the files the change touches besides tests, every file that builds or implements a changed type included; past five, answer with the split fence first.',
  )
})

test('the prompt states the brief check\'s path and length rules', () => {
  const prompt = seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')
  for (const rule of [
    'Every row under `## Files` and `## Tests` names one file, by its path from the checkout root: never a folder (`sequencer/tests/`), never an absolute path, never a path starting `../`.',
    'A file you read from the machine\'s own tree for context (an Atelier brief reading `schema/` or `cli/`) is not in the checkout: what you read there goes under `## Settled facts`, never under `## Files`.',
    '`(new)` marks only a path you looked for in the checkout and did not find.',
    'A path only a run of the change writes (a results file, a log) is no file the job changes: name it under `## Cases`, never under `## Files` or `## Files to read`.',
    'The brief is at most 100 lines: count them before you answer.',
    'A `## Files` row on a file over 300 lines names the block it changes as `path:start-end`.',
    '`# Files over 300 lines`, after the template, lists every file in the checkout that rule applies to, with its length: check each `## Files` row against it before you answer.',
  ]) expect(prompt).toContain(rule)
})

test('no case or verify needs a running server or a curl', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'No case and no `verify` line needs a running server or a curl: server behaviour is tested with injected git, gh and exec, and a live check against GitHub runs a read-only `gh api` GET.',
  )
})

test('the prompt lists a submodule path on its own Files row', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When the ask adds a git submodule, `## Files` lists `.gitmodules` and the submodule\'s path, each on its own row with the path leading it (`- site/sky-ui (new)`), the one row that names a folder: the builder runs `git submodule add <url> <path>` and `git -C <path> checkout <sha>` only for a path that list holds.',
  )
})

test('an outside brief carries ## Reproduced, ours does not', () => {
  const prompt = seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')
  expect(prompt).toContain('On someone else\'s repository the brief also carries `## Reproduced`, after `## Settled facts`')
  expect(prompt).toContain('one off that list, or chained, is refused. A caliperforge/* brief carries no `## Reproduced`.')
  expect(prompt).toContain('A caliperforge/* brief carries no `## Reproduced`. The command runs on a clean base checkout without the brief\'s new tests, so a `fails` row must fail there; when only a test the brief adds can show the bug, write `- expect: shows` with a command whose output shows it and cite the evidence under `## Settled facts`.')
})

test('the prompt carries a word-for-word block under Approach', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When the ask calls a fenced block word for word, byte for byte or verbatim, carry that block under `## Approach` exactly as the ask writes it, fence lines included.',
  )
})

const fixture = (name: string): string => readFileSync(join(import.meta.dirname, name), 'utf8')
const ask = fixture('verbatim-ask.md')
const block = '```yaml\nseat: brief_writer\neffort: high\n```'
const carrying = (copy: string): string => fixture('brief.md').replace('\n## Settled facts', `\n${copy}\n\n## Settled facts`)

test('shape refuses a brief that drops the word-for-word block', () => {
  expect(shape(fixture('brief.md'), ask, root)?.span).toBe('seat: brief_writer')
})

test('shape refuses the block with one byte changed', () => {
  expect(shape(carrying(block.replace('high', 'low')), ask, root)?.span).toBe('seat: brief_writer')
  expect(shape(carrying(block.replace('```yaml', '```')), ask, root)?.span).toBe('seat: brief_writer')
})

test('shape passes the block copied byte for byte', () => {
  expect(shape(carrying(block), ask, root)).toBeNull()
})

test('a block the ask does not call word for word is not demanded', () => {
  expect(shape(fixture('brief.md'), ask.replace('word for word', 'as below'), root)).toBeNull()
})

const ruled = fixture('ruled-ask.md')
const blocks = ruled.split(/^(?=## )/m).slice(1).map((s) => s.split('\n').filter((l) => /^[a-z ]+: /.test(l)).join('\n'))
const ruling = (copy: string): string => carrying(`## Rulings\n\n${copy}`)

test('D1: shape passes both ruling blocks under Rulings', () => {
  expect(blocks).toHaveLength(2)
  expect(shape(ruling(blocks.join('\n\n')), ruled, root)).toBeNull()
})

test('D2: a dropped ruling block is refused at its instruction', () => {
  expect(shape(ruling(blocks[0] ?? ''), ruled, root)).toEqual({
    span: 'instruction: refuse a reply that fails the shape check',
    reason: 'this ruling is not under ## Rulings word for word; copy each ruling block there unchanged',
  })
})

test('D3: a changed byte or a block outside Rulings is refused', () => {
  expect(shape(ruling(blocks.join('\n\n').replace('step 1', 'step 2')), ruled, root)?.span).toBe('instruction: save the reply as issue.md and write nothing else')
  expect(shape(carrying(blocks.join('\n\n')), ruled, root)?.span).toBe('instruction: save the reply as issue.md and write nothing else')
})

test('D4: no ruling, a fixer answer or a bare answer passes', () => {
  const answer = (heading: string): string => `${fixture('brief.md').split('\n## ')[0] ?? ''}\n\n${heading}\n\nresearch it first\n`
  expect(shape(carrying(block), ask, root)).toBeNull()
  expect(shape(fixture('brief.md'), ruled.replaceAll('## Answer from the director', '## Answer from the fixer'), root)).toBeNull()
  expect(shape(fixture('brief.md'), answer('## Answer from the director (2026-10-28)'), root)).toBeNull()
})

test('D5: the prompt copies each ruling block under Rulings', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    'When the ask carries a ruling (a `## Answer from the director` or `## Ruling` section), copy its block -- the `applies to`, `instruction`, `files`, `resume at` and `verify` lines -- under `## Rulings`, after `## Approach`, exactly as the ask writes it, one block per ruling.',
  )
})

test('D2: an Atelier brief tests services, not the tree', () => {
  expect(seat(root, 'brief_writer').prompt.replace(/\s+/g, ' ')).toContain(
    '`## Tests` for an Atelier ticket names service and model tests, and names an accessibility-tree test only for a control.',
  )
})

test('D3: atelier.md tests only services and models', () => {
  const brief = readFileSync(join(import.meta.dirname, 'atelier.md'), 'utf8')
  expect(servicesOnly(brief)).toBe(true)
  expect(servicesOnly(brief.replace('AtelierTests/NowRowModelTests.swift', 'AtelierUITests/NowScreenUITests.swift'))).toBe(false)
})

const seams = (prompt: string): boolean => {
  const headings = prompt.split('\n').filter((l) => l.startsWith('## '))
  const rows = section(prompt, '## Seams').split('\n').filter((l) => l.trim() !== '')
  return headings.at(-1) === '## Seams' && rows.length >= 1 && rows.length <= 15
}

test('D1-D3: each language prompt ends with 1 to 15 Seams lines', () => {
  for (const language of ['typescript', 'swift', 'kotlin', 'python']) {
    expect(seams(readFileSync(join(root, `seats/${language}_specialist/prompt.md`), 'utf8'))).toBe(true)
  }
})

test('D4: no Seams, 16 lines, or a later heading fails', () => {
  const rows = (n: number): string => '- row\n'.repeat(n)
  expect(seams(`# s\n\n## Seams\n\n${rows(15)}`)).toBe(true)
  expect(seams(`# s\n\n## Profile\n\n${rows(1)}`)).toBe(false)
  expect(seams(`# s\n\n## Seams\n\n${rows(16)}`)).toBe(false)
  expect(seams(`# s\n\n## Seams\n\n${rows(1)}\n## After\n`)).toBe(false)
})

const briefPacket = async (w: World, ready: () => void): Promise<string> => {
  const packets: Packet[] = []
  await tick(w.db, w.root, stub(CARRIED))
  ready()
  await tick(w.db, w.root, stub(CARRIED, 0, undefined, (p) => packets.push(p)))
  return packets[0]?.prompt ?? ''
}

test('D1-D2: a Swift packet holds its Seams, not its Profile', async () => {
  const w = world()
  dropPlan(w.db, 1)
  ours(w.root)
  internalPlan(w.db, w.root, 2)
  w.db.exec("UPDATE plans SET seat = 'swift_specialist' WHERE id = 2")
  const swift = readFileSync(join(root, 'seats/swift_specialist/prompt.md'), 'utf8')
  const prompt = await briefPacket(w, () => undefined)
  expect(prompt).toContain(`\n# Seams\n\n${section(swift, '## Seams').trim()}\n`)
  expect(prompt).not.toContain(section(swift, '## Profile').trim())
})

test('D3: a plan with no seat gets no Seams heading', async () => {
  const w = world()
  const prompt = await briefPacket(w, () => { approve(w.db, w.target) })
  expect(prompt).toContain('# hello')
  expect(prompt).not.toContain('\n# Seams\n')
})
