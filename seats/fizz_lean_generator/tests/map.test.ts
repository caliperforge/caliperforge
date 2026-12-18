import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { extract, type Node } from '../../../templates/extract.ts'
import { drawn, excerpts } from '../../../templates/map.ts'

vi.mock('../../../templates/extract.ts', async (importOriginal) => ({ ...await importOriginal<object>(), compiled: () => [] }))

const fixtures = join(import.meta.dirname, 'fixtures')
const V = readFileSync(join(fixtures, 'V.sol'))
const SELECTION = readFileSync(join(fixtures, 'entry-point-selection.json'), 'utf8')
const CONTEXT = Object.entries({
  Roles: '- none',
  Guards: '- V.deposit | reverts: totalAssets + assets > CAP with "cap" | at: src/V.sol L9-L9',
  Limits: '- V.CAP | bound: totalAssets at most 1e24 | at: src/V.sol L5-L5',
  'Outside dependencies': '- none',
  'Conversion points': '- V.convertToAssets | converts: shares to assets, rounding down at the division | at: src/V.sol L17-L19',
  Aggregates: '- V.totalAssets | parts: deposits less withdrawals | movers: V.deposit, V.withdraw | at: src/V.sol L6-L6',
  'Not tracked': '- none',
}).map(([name, row]) => `## ${name}\n\n${row}\n`).join('\n')
const MACHINE = [
  '## Signatures\n\n- V.deposit(uint256 assets) | at: src/V.sol L8-L11\n- V.withdraw(uint256 assets) | at: src/V.sol L13-L15\n'
  + '- V.convertToAssets(uint256 shares) returns (uint256) | at: src/V.sol L17-L19\n',
  '## Selected entry points\n\n- V.deposit(uint256 assets) | tier: primary\n- V.withdraw(uint256 assets) | tier: primary\n'
  + '- V.convertToAssets(uint256 shares) | tier: secondary\n',
  '## Modifiers\n\n- none\n',
].join('\n')

function project(): { root: string; handoffs: string } {
  const root = mkdtempSync(join(tmpdir(), 'cf-fizz-map-'))
  const handoffs = join(root, 'test/fizz/fizz_data/handoff')
  for (const dir of [join(root, 'out/V.sol'), join(root, 'src'), handoffs]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, 'src/V.sol'), V)
  copyFileSync(join(fixtures, 'V.ast.json'), join(root, 'out/V.sol/V.json'))
  writeFileSync(join(handoffs, '../entry-point-selection.json'), SELECTION)
  return { root, handoffs }
}

const lines = (start: number, end: number): Buffer => Buffer.from(V.toString().split('\n').slice(start - 1, end).map((l) => `${l}\n`).join(''))

test('D1: drawn writes the machine layer, keeps the agent\'s', () => {
  const { root } = project()
  expect(drawn(extract(root), SELECTION, `## Signatures\n\n- V.bogus() | at: src/V.sol L1-L1\n\n${CONTEXT}`)).toBe(`${MACHINE}\n${CONTEXT}`)
})

test('an inherited function gets its at: from the parent\'s file', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-fizz-map-'))
  for (const dir of ['out/V.sol', 'out/C.sol', 'src', 'lib']) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'lib/V.sol'), V)
  writeFileSync(join(root, 'out/V.sol/V.json'), readFileSync(join(fixtures, 'V.ast.json'), 'utf8').replace('"src/V.sol"', '"lib/V.sol"'))
  const { ast } = JSON.parse(readFileSync(join(fixtures, 'V.ast.json'), 'utf8')) as { ast: Node }
  const withdraw = { ...ast.nodes?.[1]?.nodes?.find((n) => n.name === 'withdraw'), id: 70 }
  const c = { id: 60, name: 'C', nodeType: 'ContractDefinition', src: '0:20:1', linearizedBaseContracts: [60, 50], nodes: [withdraw] }
  writeFileSync(join(root, 'src/C.sol'), 'contract C is V {}\n')
  writeFileSync(join(root, 'out/C.sol/C.json'), JSON.stringify({ ast: { absolutePath: 'src/C.sol', id: 61, nodeType: 'SourceUnit', src: '0:20:1', nodes: [c] } }))
  const facts = extract(root)
  expect(facts.inherited.map((s) => s.name)).toEqual(['C.deposit', 'C.convertToAssets'])
  expect(drawn(facts, '[]', '')).toContain('- C.deposit(uint256 assets) | at: lib/V.sol L8-L11\n')
})

test('D2: excerpts are V.sol\'s bytes for the cited lines', () => {
  const { root, handoffs } = project()
  const dir = join(handoffs, 'excerpts')
  excerpts(root, `${MACHINE}\n${CONTEXT}`, dir)
  expect(readFileSync(join(dir, 'guards-1.sol.txt'))).toEqual(lines(9, 9))
  expect(readFileSync(join(dir, 'conversion-points-1.sol.txt'))).toEqual(lines(17, 19))
})
