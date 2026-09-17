/**
 * Test isolation — no test may touch the user's real config directory.
 *
 * `App` renders the full shell, and the shell persists layout (`layout-store`)
 * and reads sessions. Without this, merely rendering the App in a test writes
 * panes into `~/.waw/tui/layout.json` — the user's own layout, silently
 * rewritten by fixtures like `defect` / `p-left` that exist only to be rendered.
 *
 * Redirecting the one variable that decides the config root is the whole fix:
 * `resolveConfigDir` prefers `TUI_CONFIG_DIR`, and every store goes through it,
 * so one assignment keeps every test — present and future — out of the real
 * directory.
 *
 * A FRESH directory per test, not per file: the shell persists layout, so a test
 * that docks a pane leaves it on disk for the next test in the same file, and
 * the suite becomes order-dependent (a pane count from test 1 decides whether
 * test 3's assertion holds). Resetting per test makes each one start from the
 * state a real first run would have.
 */
import { beforeEach } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

beforeEach(() => {
  process.env.TUI_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'waw-tui-test-'))
})
