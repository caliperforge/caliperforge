import { join } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { root: join(import.meta.dirname, '..'), include: ['scale/*.test.ts'], testTimeout: 3_600_000, hookTimeout: 3_600_000 },
})
