/**
 * Engineering-tree bootstrap for desktop projects.
 *
 * Opening or creating a `tree` project (and explicitly converting a local one)
 * mounts `.bdynd` and — when the timeline is empty — takes the first snapshot.
 * A plain local project is never mounted automatically: the kind gate lives in
 * `lib/bootstrap-policy.ts`, which this module applies before any host call.
 * This module owns the sequence, its per-project state and the failure policy
 * the user chose:
 *
 *  - a failed stage is NOT shown as an error. The host composes a repair prompt
 *    from the stage and message, opens a 工程树自动修复 conversation and the
 *    default model diagnoses the project; when that run ends, bootstrap runs
 *    again (at most `MAX_REPAIR_ATTEMPTS` times).
 *  - `skipped:'busy'` (a turn is writing in the project) is routine: nothing is
 *    touched, and the bootstrap is retried once when that run ends.
 *  - a missing `native/bdy-core` build is not repairable by a model: it ends in
 *    `degraded` with the build command as the note.
 *
 * Netdisk binding happens after success, off the critical path: if the account
 * is logged in and exactly one same-named remote project exists, bind it; if
 * the choice is ambiguous, say so in one grey line and do nothing.
 */
import { emptySession } from '../fixtures'
import { planNetdiskAutoBind } from '../lib/netdisk-autobind'
import {
  bootstrapDecision,
  type BootstrapBlockReason,
  type BootstrapTrigger,
} from '../lib/bootstrap-policy'
import { bindProject } from './netdisk-store'
import { setSessionModel } from '../llm/session-models'
import { getLlmHub } from '../llm/store'
import type { Action } from '../store/actions'
import type { AppState, Project } from '../types'
import {
  tuiFetchNetdiskStatus,
  tuiNetdiskProjects,
  tuiTreeBootstrap,
  tuiUpsertProject,
} from './tui-host-api'
import type { TuiTreeBootstrap } from './tui-types'
import { loadTree } from './tree-store'
import { MAX_REPAIR_ATTEMPTS, repairExhausted, repairTree } from './tree-repair'

export type BootstrapPhase =
  'idle' | 'checking' | 'initializing' | 'snapshotting' | 'repairing' | 'ready' | 'degraded'

export type BootstrapState = {
  phase: BootstrapPhase
  /** False only when the host says `native/bdy-core` is not built. */
  available: boolean
  /** Repair runs started for this project; capped by MAX_REPAIR_ATTEMPTS. */
  attempts: number
  error: string | null
  /** One quiet line for the node-tree header, never an error toast. */
  note: string | null
  root: string | null
  origin: string | null
  imported: number
  firstSnapshot: boolean
  nodeId: string | null
  /** The first-snapshot or repair conversation, when this bootstrap made one. */
  sessionId: string | null
  blockedReason: BootstrapBlockReason | null
  updatedAt: number
}

type BootstrapDeps = {
  dispatch: (action: Action) => void
  getState: () => AppState
}

type BootstrappableProject = Pick<Project, 'id' | 'name' | 'kind' | 'location' | 'archived'>

const EMPTY: BootstrapState = {
  phase: 'idle',
  available: true,
  attempts: 0,
  error: null,
  note: null,
  root: null,
  origin: null,
  imported: 0,
  firstSnapshot: false,
  nodeId: null,
  sessionId: null,
  blockedReason: null,
  updatedAt: 0,
}

let deps: BootstrapDeps | null = null

const states = new Map<string, BootstrapState>()
const attempts = new Map<string, number>()
const lastAttempt = new Map<string, number>()
const inflight = new Map<string, Promise<BootstrapState>>()
/** Repair conversation → its project, so a run end can retry. */
const repairBySession = new Map<string, string>()
/** Projects whose bootstrap hit "busy"; retried when that run ends. */
const idleRetry = new Set<string>()
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getBootstrapVersion(): number {
  return version
}

export function subscribeBootstrap(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function bootstrapState(projectId: string): BootstrapState {
  return states.get(projectId) ?? EMPTY
}

/** A mount or repair is in flight for this project. */
export function isBootstrapping(projectId: string): boolean {
  return inflight.has(projectId)
}

export function configureTreeBootstrap(next: BootstrapDeps | null): void {
  deps = next
}

function patch(projectId: string, next: Partial<BootstrapState>): void {
  states.set(projectId, { ...bootstrapState(projectId), ...next, updatedAt: Date.now() })
  emit()
}

function liveProject(projectId: string): Project | undefined {
  return deps?.getState().projects.find((project) => project.id === projectId)
}

/** A run is writing in this project: bootstrap would race its tool calls. */
function projectHasLiveRun(projectId: string): boolean {
  const state = deps?.getState()
  if (!state) return false
  return state.sessions.some(
    (session) => session.projectId === projectId && Boolean(state.runsBySession[session.id]),
  )
}

function attachConversation(projectId: string, sessionId: string, title: string): void {
  const state = deps?.getState()
  if (state?.sessions.some((session) => session.id === sessionId)) return
  const modelId = getLlmHub().activeModelId
  setSessionModel(sessionId, modelId)
  deps?.dispatch({
    type: 'attach-session',
    session: { ...emptySession(projectId, title, sessionId, modelId), bodyLoaded: false },
  })
}

/** Flip `local` → `tree` once, in state and on the host. */
function markTree(projectId: string): void {
  const project = liveProject(projectId)
  if (!project || project.kind === 'tree') return
  deps?.dispatch({ type: 'project-kind', id: projectId, kind: 'tree' })
  void tuiUpsertProject({ ...project, kind: 'tree' })
}

/** Retry once when the run that made bootstrap "busy" has ended. */
function scheduleIdleRetry(projectId: string): void {
  idleRetry.add(projectId)
}

/**
 * Start (or join) the bootstrap for one project.
 *
 * Single-flight per project: the sidebar, the open dialog and the hydrate pass
 * can all ask within a second, and a second `git init` is not merely wasteful —
 * the host answers 409 and the caller would paint that as a failure.
 */
export async function bootstrapProject(
  project: BootstrappableProject,
  trigger: BootstrapTrigger,
): Promise<BootstrapState> {
  const running = inflight.get(project.id)
  if (running) return running

  const current = liveProject(project.id) ?? project
  const decision = bootstrapDecision({
    project: current,
    trigger,
    isRunning: projectHasLiveRun(project.id),
    lastAttemptAt: lastAttempt.get(project.id),
    now: Date.now(),
  })
  if (!decision.run) {
    patch(project.id, { blockedReason: decision.reason })
    if (decision.reason === 'busy') scheduleIdleRetry(project.id)
    return bootstrapState(project.id)
  }

  lastAttempt.set(project.id, Date.now())
  idleRetry.delete(project.id)
  const run = runBootstrap(current).finally(() => inflight.delete(project.id))
  inflight.set(project.id, run)
  return run
}

async function runBootstrap(project: BootstrappableProject): Promise<BootstrapState> {
  patch(project.id, {
    phase: 'checking',
    blockedReason: null,
    error: null,
    note: null,
    available: true,
  })
  patch(project.id, { phase: 'initializing' })
  const reply = await tuiTreeBootstrap({ location: project.location, projectId: project.id })

  if (reply.available === false) {
    // No Go build to talk to: a model cannot repair that.
    patch(project.id, {
      phase: 'degraded',
      available: false,
      error: null,
      note: reply.message ?? '缺少 native/bdy-core 构建（pnpm build:bdy-core）',
    })
    return bootstrapState(project.id)
  }
  if (reply.skipped === 'busy') {
    patch(project.id, { phase: 'idle', note: '项目里有任务在运行，空下来后再初始化工程树' })
    scheduleIdleRetry(project.id)
    return bootstrapState(project.id)
  }
  if (!reply.ok) return handleFailure(project, reply)

  patch(project.id, {
    phase: reply.firstSnapshot ? 'snapshotting' : 'ready',
    available: true,
    error: null,
    note: null,
    root: reply.root ?? null,
    origin: reply.origin ?? null,
    imported: reply.imported ?? 0,
    firstSnapshot: Boolean(reply.firstSnapshot),
    nodeId: reply.nodeId ?? null,
    sessionId: reply.sessionId ?? null,
  })
  markTree(project.id)
  if (reply.sessionId) attachConversation(project.id, reply.sessionId, '工程树初始化')
  await loadTree(project.id, project.location, { force: true })
  patch(project.id, { phase: 'ready' })
  // Off the critical path: binding never delays "ready".
  void bindNetdisk(project, reply.root ?? project.location)
  return bootstrapState(project.id)
}

async function handleFailure(
  project: BootstrappableProject,
  reply: TuiTreeBootstrap,
): Promise<BootstrapState> {
  if (reply.stage === 'resolve') {
    // The path itself is refused (remote, home, repository, missing): there is
    // nothing in the project for a model to repair.
    patch(project.id, {
      phase: 'degraded',
      error: null,
      note: reply.message ?? '这个目录不能做工程树',
    })
    return bootstrapState(project.id)
  }
  const used = attempts.get(project.id) ?? 0
  if (repairExhausted(used)) {
    patch(project.id, {
      phase: 'degraded',
      error: reply.message ?? '工程树初始化失败',
      note: `自动修复未完成（${used}/${MAX_REPAIR_ATTEMPTS} 次）· 可手动重试`,
    })
    return bootstrapState(project.id)
  }
  attempts.set(project.id, used + 1)
  patch(project.id, {
    phase: 'repairing',
    attempts: used + 1,
    error: null,
    note: '工程树初始化未完成，正在自动修复…',
  })
  const outcome = await repairTree({
    location: project.location,
    projectId: project.id,
    stage: reply.stage ?? 'init',
    message: reply.message ?? 'unknown',
    ...(typeof reply.nodeCount === 'number' ? { nodeCount: reply.nodeCount } : {}),
  })
  if (!outcome.ok || !outcome.sessionId) {
    patch(project.id, {
      phase: 'degraded',
      error: reply.message ?? null,
      note: '自动修复未能启动 · 可手动重试',
    })
    return bootstrapState(project.id)
  }
  repairBySession.set(outcome.sessionId, project.id)
  attachConversation(project.id, outcome.sessionId, '工程树自动修复')
  patch(project.id, { sessionId: outcome.sessionId, note: '正在自动修复工程树…' })
  // Still 'repairing' — the retry starts when that run ends.
  return bootstrapState(project.id)
}

/**
 * One terminal run event, forwarded by the provider.
 *
 * Two unrelated waits key off it: a repair run that just finished (retry the
 * bootstrap) and a project that was busy when bootstrap was asked (retry once).
 * Both are debounced a beat so the run's own file writes have settled.
 */
export function noteBootstrapRunEnded(sessionId: string): void {
  const repairProjectId = repairBySession.get(sessionId)
  if (repairProjectId) {
    repairBySession.delete(sessionId)
    retry(repairProjectId, 'repair-retry')
    return
  }
  const state = deps?.getState()
  const projectId = state?.sessions.find((session) => session.id === sessionId)?.projectId
  if (!projectId || !idleRetry.has(projectId)) return
  if (projectHasLiveRun(projectId)) return
  retry(projectId, 'idle-retry')
}

function retry(projectId: string, trigger: BootstrapTrigger): void {
  const existing = retryTimers.get(projectId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    retryTimers.delete(projectId)
    const project = liveProject(projectId)
    if (!project) return
    void bootstrapProject(project, trigger)
  }, 400)
  retryTimers.set(projectId, timer)
}

/**
 * After a hydrate, give every already-`tree` project its (idempotent) mount
 * check and, when it has no snapshot yet, the first one. Serial and delayed:
 * the sidebar should paint before a project's Git history is walked.
 */
export function bootstrapHydratedProjects(projects: Pick<Project, 'id' | 'kind'>[]): void {
  const trees = projects.filter((project) => project.kind === 'tree')
  if (trees.length === 0) return
  setTimeout(() => {
    void (async () => {
      for (const tree of trees) {
        const project = liveProject(tree.id)
        if (!project) continue
        await bootstrapProject(project, 'hydrate')
      }
    })()
  }, 1_500)
}

/**
 * Bind the same-named netdisk project, quietly.
 *
 * The plan is narrow on purpose (`planNetdiskAutoBind`): one exact match or
 * nothing. The result is a note, never an error and never a repair.
 */
async function bindNetdisk(project: BootstrappableProject, root: string): Promise<void> {
  const status = await tuiFetchNetdiskStatus(root)
  if (!status.ok || !status.token.valid) return
  const appRoot = status.sync?.appRoot ?? ''
  if (!appRoot) return
  const repos = await tuiNetdiskProjects(root)
  if (!repos.ok) return
  const name =
    root
      .replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .filter(Boolean)
      .at(-1) ?? ''
  const plan = planNetdiskAutoBind({
    appRoot,
    name,
    repos: repos.repos,
    ...(status.sync?.project?.projectId ? { localProjectId: status.sync.project.projectId } : {}),
  })
  if (plan.action === 'ambiguous') {
    patch(project.id, { note: `网盘里有多个同名项目「${name}」，未自动绑定` })
    return
  }
  if (plan.action === 'bound-elsewhere') {
    patch(project.id, { note: `网盘项目「${name}」已绑到别的本地项目，未自动绑定` })
    return
  }
  if (plan.action !== 'bind') return
  const bound = await bindProject({
    location: root,
    treeProjectId: project.id,
    remoteRoot: plan.remoteRoot,
    name: plan.name,
    ...(plan.projectId ? { projectId: plan.projectId } : {}),
  })
  if (bound) patch(project.id, { note: `已绑定网盘同名项目「${name}」` })
}
