import { expect, test } from 'vitest'
import { unpinned } from '../unpinned.ts'

const ASK = '# bump the sdk\n\n- **D1** Pin `google-cloud-bigquery` exactly at the latest stable on PyPI\n'

const SHA = '5e055f15c287aa3df3b1909327b69b198ee9cbc3'

const answer = (body: string): string => `${ASK}\n## Answer from the director (2026-12-01)\n\n${body}\n`

test('an answer with a sha but no version still asks', () => {
  expect(unpinned(answer(`use ${SHA}`))).toBe('the ask pins a dependency at the latest stable, which the brief writer cannot look up: '
    + 'give its version and the 40-hex commit its release tag points at (- **D1** Pin `google-cloud-bigquery` exactly at the latest stable on PyPI)')
})

test('an answer with a version and a sha is pinned', () => {
  expect(unpinned(answer(`2.60.0 at ${SHA}`))).toBeNull()
})

test('the phrase only inside an answer is pinned', () => {
  expect(unpinned('# bump the sdk\n\n## Answer from the director (2026-12-01)\n\nnot the latest stable\n')).toBeNull()
})

test('an ask without the phrase is pinned', () => {
  expect(unpinned('# bump the sdk\n\n- **D1** pin it at v9.7.1\n')).toBeNull()
})
