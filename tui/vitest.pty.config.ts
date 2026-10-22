/**
 * The PTY suite — a second, slower track next to the in-process tests.
 *
 * Kept OUT of the default `vitest.config.ts` include so `pnpm test` (and the CI
 * gate) does not depend on node-pty, a native module that has to compile. Run it
 * with `pnpm --filter @waw/tui test:pty`, which builds `dist/cli.js` first: these
 * tests drive the artifact users actually run, not the source tree.
 */
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    // Only the PTY track. `test/setup.ts` is deliberately absent: it redirects
    // TUI_CONFIG_DIR for the in-process tests, while each PtySession sandboxes
    // itself per run.
    include: ['test/pty/**/*.test.ts'],
    // Every test boots a real process and waits on a real screen. Running files
    // one at a time keeps the boot budget honest — parallel ptys starve each
    // other and turn timing assertions into coin flips.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
