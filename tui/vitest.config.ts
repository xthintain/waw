import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['test/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    // `test/pty/**` drives a real pty through node-pty, a native module that must
    // compile. It is a separate, opt-in track (`pnpm --filter @waw/tui test:pty`)
    // so this gate — the one CI runs — never depends on a native build.
    // `test/screen.test.ts` unit-tests the PTY grid emulator and deliberately
    // stays HERE: the instrument must be verified by the gate everybody runs.
    exclude: ['test/pty/**', '**/node_modules/**'],
    // Redirects TUI_CONFIG_DIR to a temp dir, so no test writes into the user's
    // real ~/.waw/tui (rendering the App used to persist panes there).
    setupFiles: ['test/setup.ts'],
  },
})
