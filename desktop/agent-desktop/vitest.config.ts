import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = path.dirname(fileURLToPath(import.meta.url))

// The desktop shell has no backend of its own: its testable surface is the
// pure mapping/reducer layer under src/. Browser-only components are covered by
// `pnpm build` (tsc) instead.
export default defineConfig({
  resolve: {
    // Same alias the Vite build uses, so tests can cover src/lib modules that
    // import the shared contract.
    alias: {
      '@waw/shared-types': path.resolve(here, '../../packages/shared-types/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
