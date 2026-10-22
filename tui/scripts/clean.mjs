// Dev utility: wipe `dist` before a build so removed sources never leave orphan
// artifacts behind (a stale dist file is indistinguishable from "the old code is
// still running"). Run via `pnpm --filter @waw/tui build`.
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
rmSync(join(root, 'dist'), { recursive: true, force: true })
