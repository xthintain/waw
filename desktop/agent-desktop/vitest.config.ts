import { defineConfig } from 'vitest/config'

// The desktop shell has no backend of its own: its testable surface is the
// pure mapping/reducer layer under src/. Browser-only components are covered by
// `pnpm build` (tsc) instead.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
