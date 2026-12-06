/**
 * The mechanism plugins that ship inside this program, in load order.
 *
 * `src/plugin/` is the INFRASTRUCTURE (the API a plugin compiles against, the
 * loader, the module bridge, the bundled host contract). This directory is the
 * CONTENT: the mechanisms the agent itself is made of, written against that same
 * contract so they are visible in `/modules` and switchable like any third-party
 * plugin.
 *
 * Order matters only where one mechanism expects another's module to exist
 * (`needs`), and even then the registry — not this list — is what enforces it.
 */
import type { BundledPlugin } from '../plugin/bundled.js'
import { attachmentPlugin } from './attachment/index.js'
import { designTreePlugin } from './design-tree/index.js'
import { githubDiscoverPlugin } from './github-discover/index.js'
import { goalPlugin } from './goal/index.js'
import { hooksPlugin } from './hooks/index.js'
import { memoryPlugin } from './memory/index.js'
import { observabilityPlugin } from './observability/index.js'
import { planPlugin } from './plan/index.js'
import { presentPlugin } from './present/index.js'
import { pursuitPlugin } from './pursuit/index.js'
import { remotePlugin } from './remote/index.js'
import { schedulerPlugin } from './scheduler/index.js'
import { specPlugin } from './spec/index.js'
import { subagentPlugin } from './subagent/index.js'
import { tasksPlugin } from './tasks/index.js'
import { titlePlugin } from './title/index.js'
import { workflowPlugin } from './workflow/index.js'

export const BUNDLED_PLUGINS: readonly BundledPlugin[] = [
  attachmentPlugin,
  githubDiscoverPlugin,
  goalPlugin,
  hooksPlugin,
  memoryPlugin,
  observabilityPlugin,
  planPlugin,
  // After observability: its turnStart stage is synchronous, and an async stage
  // ahead of it would let a caller that does not await the pipeline finish a
  // turn before the ledger has recorded its start.
  designTreePlugin,
  presentPlugin,
  pursuitPlugin,
  remotePlugin,
  schedulerPlugin,
  specPlugin,
  subagentPlugin,
  tasksPlugin,
  titlePlugin,
  workflowPlugin,
]
