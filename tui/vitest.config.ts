import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['test/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    // Redirects TUI_CONFIG_DIR to a temp dir, so no test writes into the user's
    // real ~/.waw/tui (rendering the App used to persist panes there).
    setupFiles: ['test/setup.ts'],
  },
})
