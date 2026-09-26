// Give the built CLI its executable bit back.
//
// `tsc` writes files 644, so every build strips the bit — and a CLI on `PATH`
// (`/usr/bin/waw-tui` → `dist/cli.js`) then fails with `execvp(3) failed.:
// Permission denied`, which reads like a broken install rather than a missing
// mode. Run after `tsc` so a rebuild is always runnable.
import { chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
for (const file of ['cli.js']) {
  try {
    chmodSync(join(root, 'dist', file), 0o755)
  } catch (err) {
    console.error(`could not mark dist/${file} executable: ${err.message}`)
    process.exit(1)
  }
}
