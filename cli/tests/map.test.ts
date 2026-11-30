import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { INLINE } from '../../runner/inlined.ts'
import { map, write } from '../map.ts'

const text = map(join(import.meta.dirname, '../..'))
const paths = [...text.matchAll(/^- `(.+?)`/gm)].map((m) => m[1])

test('each non-test .ts file, sorted, with its purpose and exports', () => {
  expect(text).toContain('- `store/verdict.ts` — The one verdict shape: a rail and a review both end in a `verdicts` row.\n  - Verdict\n')
  expect(text).toContain('- `cli/map.ts` — The repo map: every source file, its purpose and its exports, for the seats that read a checkout.\n  - MAP\n  - map\n  - write\n')
  expect(paths).not.toContain('cli/tests/digests.test.ts')
  expect(paths).not.toContain('runner/tests/language-seat.ts')
  expect(paths).toEqual([...paths].sort())
})

test('a shebang is not a purpose', () => {
  expect(text).toContain('- `cli/cf.ts`\n')
})

test('the map of this repo stays under 40,000 characters', () => {
  expect(text.length).toBeLessThan(40_000)
})

test('a map past INLINE stops under it and counts the rest', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-map-'))
  for (let i = 0; i < 100; i += 1) writeFileSync(join(root, `f${String(i).padStart(3, '0')}.ts`), `/** ${'x'.repeat(1000)} */\n`)
  const capped = map(root)
  const k = Number(/\n- … (\d+) more files\n$/.exec(capped)?.[1])
  expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(INLINE)
  expect([...capped.matchAll(/^- `/gm)].length + k).toBe(100)
})

test('write puts the map of a tree at its root', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-map-'))
  writeFileSync(join(root, 'a.ts'), '/** One constant. */\nexport const a = 1\n')
  expect(readFileSync(write(root), 'utf8')).toBe('# MAP.md — written by `cf map`\n\n- `a.ts` — One constant.\n  - a\n')
})

const canvas = `//
//  Canvas.swift
//  Atelier
//
import SwiftUI

let scale = 2

@MainActor final class Store {
    func draw() {}
    static func make() -> Store { Store() }
}

public struct Box<T>: Sendable {
    enum Kind {}
}

@available(iOS 17, *)
extension Array where Element == Int {
    func total() -> Int { reduce(0, +) }
}

func render(_ store: Store) {}
`

test('Swift files list top-level declarations beside .ts entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-map-'))
  mkdirSync(join(root, 'Sources'))
  mkdirSync(join(root, 'Tests'))
  writeFileSync(join(root, 'a.ts'), '/** One constant. */\nexport const a = 1\n')
  writeFileSync(join(root, 'Sources/Canvas.swift'), canvas)
  writeFileSync(join(root, 'Tests/CanvasTests.swift'), 'final class CanvasTests {}\n')
  expect(readFileSync(write(root), 'utf8')).toBe('# MAP.md — written by `cf map`\n\n'
    + '- `Sources/Canvas.swift`\n  - class Store\n  - struct Box\n  - extension Array\n  - func render\n'
    + '- `a.ts` — One constant.\n  - a\n')
})

test('a Swift doc comment is a purpose', () => {
  const root = mkdtempSync(join(tmpdir(), 'cf-map-'))
  writeFileSync(join(root, 'Doc.swift'), '/// Draws the canvas.\n')
  expect(map(root)).toBe('# MAP.md — written by `cf map`\n\n- `Doc.swift` — Draws the canvas.\n')
})

test('the map is never committed', () => {
  expect(readFileSync(join(import.meta.dirname, '../../.gitignore'), 'utf8').split('\n')).toContain('MAP.md')
})
