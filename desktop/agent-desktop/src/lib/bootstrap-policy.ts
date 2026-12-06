/**
 * When a project's engineering-tree bootstrap may run.
 *
 * Pure so the rules can be tested without a host: the opening flow fires this
 * from four places (hydrate, open, create, convert), and a rule that lived in
 * each of them would eventually disagree with the others.
 *
 * Bootstrap may `git init`, import history and install hooks, so it is limited
 * to projects that actually have a local directory. A cooldown keeps a flapping
 * host from re-running it on every sidebar render; the manual triggers
 * (`convert`, `manual`, `repair-retry`) are the user or the repair loop asking
 * on purpose.
 *
 * Only `tree` projects mount automatically. Opening a plain local project must
 * leave it plain: the two kinds have separate entry points (`打开 / 创建项目`
 * vs `工程树项目`), and a project becomes a tree only through `转为工程树`,
 * which arrives here as `convert`.
 */
import type { Project } from '../types'

export type BootstrapTrigger =
  | 'hydrate'
  | 'open'
  | 'create'
  /** `转为工程树` on an existing local project: the explicit upgrade. */
  | 'convert'
  | 'manual'
  | 'repair-retry'
  /** The host said "busy"; this is the retry after that run ended. */
  | 'idle-retry'

export type BootstrapBlockReason =
  | 'no-project'
  | 'remote'
  /** The default project has no directory of its own. */
  | 'default'
  /** A plain local project: automatic triggers never convert it. */
  | 'not-tree'
  | 'archived'
  | 'busy'
  | 'cooldown'

export type BootstrapDecision = { run: true } | { run: false; reason: BootstrapBlockReason }

/** Long enough to cover an open/close of the sidebar, short enough to retry. */
export const BOOTSTRAP_COOLDOWN_MS = 60_000

/** The user (or the repair loop) asked for this specific project. */
const EXPLICIT: ReadonlySet<BootstrapTrigger> = new Set<BootstrapTrigger>([
  'convert',
  'manual',
  'repair-retry',
  'idle-retry',
])

const BYPASS_COOLDOWN: ReadonlySet<BootstrapTrigger> = new Set<BootstrapTrigger>([
  'manual',
  'repair-retry',
  'idle-retry',
])

export function bootstrapDecision(input: {
  project: Pick<Project, 'kind' | 'location' | 'archived'> | null | undefined
  trigger: BootstrapTrigger
  /** A run is writing in this project: init would race its tool calls. */
  isRunning: boolean
  /** When this project was last asked, if it was. */
  lastAttemptAt?: number
  now: number
}): BootstrapDecision {
  const { project, trigger } = input
  if (!project) return { run: false, reason: 'no-project' }
  if (project.kind === 'remote') return { run: false, reason: 'remote' }
  if (!project.location.trim()) return { run: false, reason: 'default' }
  // Opening / creating / hydrating a local project must not turn it into a
  // tree; only the explicit conversion, the retries of a run already under
  // way, and the panel's manual retry may start one.
  if (project.kind !== 'tree' && !EXPLICIT.has(trigger)) {
    return { run: false, reason: 'not-tree' }
  }
  // Archiving is a deliberate "put this away"; only an explicit user action
  // brings a tree back.
  if (project.archived && !EXPLICIT.has(trigger)) return { run: false, reason: 'archived' }
  if (input.isRunning) return { run: false, reason: 'busy' }
  if (!BYPASS_COOLDOWN.has(trigger) && input.lastAttemptAt !== undefined) {
    if (input.now - input.lastAttemptAt < BOOTSTRAP_COOLDOWN_MS) {
      return { run: false, reason: 'cooldown' }
    }
  }
  return { run: true }
}

/**
 * Tree-only work (branch consumption) applies after bootstrap succeeded —
 * that is when the project's kind flips to `tree`. A plain local project has
 * no `.bdynd` the branch hook could have written to.
 */
export function isTreeProject<T extends Pick<Project, 'kind' | 'location'>>(
  project: T | null | undefined,
): project is T {
  if (!project) return false
  if (project.kind !== 'tree') return false
  return Boolean(project.location.trim())
}
