/**
 * Git branch creations become timeline forks, and the user lands on the fork.
 *
 * The chain has three links: the Go kernel's `reference-transaction` hook
 * records a branch creation, the host's `/tree/branches/consume` turns it into
 * a fork node plus an empty conversation, and this module drives the desktop
 * side of the user's chosen behaviour — "block on it, show progress in the
 * panel, then enter the fork's conversation when it exists".
 *
 * Two rules keep that from being intrusive:
 *
 *  - consumption only starts when `pending` is non-empty, so an ordinary run
 *    end never flashes the panel;
 *  - entering happens only when the fork is on the branch Git is on, the
 *    project is still the one on screen, and no run is live (the lock waits
 *    for the current run to end instead of interrupting it).
 */
import type { Action } from '../store/actions'
import type { AppState, Project } from '../types'
import { isTreeProject } from '../lib/bootstrap-policy'
import { isBootstrapping } from './tree-bootstrap'
import { enterNodeInFocus } from './tree-navigate'
import { loadTree, nodeTreeUi, openNodeTree, treeState } from './tree-store'
import { tuiTreeConsumeBranches, tuiTreePendingBranches } from './tui-host-api'
import type { TuiBranchFork, TuiTimelineNode } from './tui-types'

export type BranchPhase = 'idle' | 'checking' | 'consuming' | 'waiting' | 'entering'

export type BranchState = {
  phase: BranchPhase
  /** Fork nodes waiting to be entered (0 once the user is there). */
  count: number
  branch: string | null
  message: string | null
  updatedAt: number
}

type BranchDeps = {
  dispatch: (action: Action) => void
  getState: () => AppState
}

const EMPTY: BranchState = { phase: 'idle', count: 0, branch: null, message: null, updatedAt: 0 }

/** Debounce after a run ends: the run's own writes must settle first. */
const RUN_END_DEBOUNCE_MS = 250
/** How long a fork waits for the running turn before giving up quietly. */
const WAIT_TIMEOUT_MS = 10 * 60_000
const WAIT_POLL_MS = 500

let deps: BranchDeps | null = null

const states = new Map<string, BranchState>()
const inflight = new Map<string, Promise<void>>()
const endTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** Forks already entered once: a replayed event must not drag the user back. */
const enteredForks = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getBranchVersion(): number {
  return version
}

export function subscribeBranches(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function branchState(projectId: string): BranchState {
  return states.get(projectId) ?? EMPTY
}

export function configureTreeBranch(next: BranchDeps | null): void {
  deps = next
}

function patch(projectId: string, next: Partial<BranchState>): void {
  states.set(projectId, { ...branchState(projectId), ...next, updatedAt: Date.now() })
  emit()
}

function projectOf(projectId: string): Project | undefined {
  return deps?.getState().projects.find((project) => project.id === projectId)
}

function activeProjectId(): string | null {
  const state = deps?.getState()
  if (!state) return null
  return state.sessions.find((session) => session.id === state.activeSessionId)?.projectId ?? null
}

/**
 * One terminal run event, forwarded by the provider.
 *
 * Only projects that are already trees are considered: a plain local project
 * has no `.bdynd` for the hook to have written to.
 */
export function noteTreeRunEnded(sessionId: string): void {
  const state = deps?.getState()
  if (!state) return
  const projectId = state.sessions.find((session) => session.id === sessionId)?.projectId
  if (!projectId) return
  const project = projectOf(projectId)
  if (!isTreeProject(project)) return
  const existing = endTimers.get(projectId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    endTimers.delete(projectId)
    void consumeBranchForks(projectId, { autoEnter: true })
  }, RUN_END_DEBOUNCE_MS)
  endTimers.set(projectId, timer)
}

/**
 * Open the node tree and pick up any branch created from a terminal meanwhile
 * (`git switch -c` inside a shell tool leaves no run-end event of its own).
 */
export function openNodeTreeWithBranches(projectId: string): void {
  openNodeTree(projectId)
  void consumeBranchForks(projectId, { autoEnter: false })
}

/**
 * Consume pending branch creations for one project.
 *
 * Resolves when the nodes exist and (for `autoEnter`) the user is on the fork's
 * conversation — or when there was nothing to do, which is the common case.
 */
export async function consumeBranchForks(
  projectId: string,
  options: { autoEnter?: boolean } = {},
): Promise<void> {
  const running = inflight.get(projectId)
  if (running) return running
  const run = consumeNow(projectId, options).finally(() => inflight.delete(projectId))
  inflight.set(projectId, run)
  return run
}

async function consumeNow(projectId: string, options: { autoEnter?: boolean }): Promise<void> {
  const project = projectOf(projectId)
  if (!isTreeProject(project)) return
  // A bootstrap owns the project (it may `git init` and snapshot): consuming
  // now would race the node it is about to append.
  if (isBootstrapping(projectId)) return

  patch(projectId, { phase: 'checking' })
  const pending = await tuiTreePendingBranches(project.location)
  // Forks the user already entered are not news: a replayed run-end event must
  // not reopen the panel (the node ids are deterministic, so this compares the
  // same ids the consume reply will return).
  const pendingList = (pending.pending ?? []).filter((item) => !enteredForks.has(item.nodeId))
  if (!pending.ok || pendingList.length === 0) {
    patch(projectId, { phase: 'idle', count: 0, branch: null, message: null })
    return
  }

  const branchCount = pendingList.length
  patch(projectId, {
    phase: 'consuming',
    count: branchCount,
    branch: pendingList[0]?.branch ?? null,
    message: `正在初始化分支节点（${branchCount}）…`,
  })
  if (options.autoEnter) openNodeTree(projectId)

  const reply = await tuiTreeConsumeBranches({ location: project.location, projectId })
  await loadTree(projectId, project.location, { force: true })
  if (!reply.ok) {
    patch(projectId, {
      phase: 'idle',
      count: 0,
      message: reply.message ?? '分支节点初始化失败',
    })
    return
  }

  const forks = reply.forks ?? []
  const fork =
    [...forks]
      .filter((item) => item.branch === reply.currentBranch)
      .sort((a, b) => b.timeMs - a.timeMs)[0] ?? latestFork(forks)
  if (!fork) {
    patch(projectId, { phase: 'idle', count: 0, branch: reply.currentBranch ?? null })
    return
  }
  if (enteredForks.has(fork.nodeId)) {
    patch(projectId, { phase: 'idle', count: 0, branch: fork.branch })
    return
  }

  patch(projectId, {
    count: 1,
    branch: fork.branch,
    message: `分支 ${fork.branch} 已创建`,
  })

  if (!options.autoEnter) {
    // Manual open: make the fork visible without moving the user's screen.
    patch(projectId, { phase: 'idle' })
    return
  }
  if (activeProjectId() !== projectId) {
    // The user moved on; the row keeps a count badge until they come back.
    patch(projectId, { phase: 'idle', message: `分支 ${fork.branch} 已创建` })
    return
  }

  if (reply.live && reply.liveSessions && reply.liveSessions.length > 0) {
    patch(projectId, {
      phase: 'waiting',
      message: `等待当前任务结束后进入 ${fork.branch}…`,
    })
    const outcome = await waitForIdle(reply.liveSessions, projectId)
    if (outcome !== 'idle') {
      patch(projectId, { phase: 'idle', message: `分支 ${fork.branch} 已创建` })
      return
    }
  }

  patch(projectId, { phase: 'entering', message: `正在进入 ${fork.branch}…` })
  const node = nodeForFork(projectId, fork)
  enteredForks.add(fork.nodeId)
  const result = await enterNodeInFocus(
    { projectId, location: project.location, node, restore: false },
    {
      dispatch: (action) => deps?.dispatch(action),
      hasSession: (id) => Boolean(deps?.getState().sessions.some((session) => session.id === id)),
    },
  )
  patch(projectId, {
    phase: 'idle',
    count: result.ok ? 0 : 1,
    message: result.ok ? null : result.message,
  })
}

function latestFork(forks: TuiBranchFork[]): TuiBranchFork | undefined {
  return [...forks].sort((a, b) => b.timeMs - a.timeMs)[0]
}

/**
 * The list's node for this fork, or a stand-in built from the consume reply.
 * The stand-in is enough for navigation: entering only needs id + conversation.
 */
function nodeForFork(projectId: string, fork: TuiBranchFork): TuiTimelineNode {
  const listed = treeState(projectId).nodes.find((node) => node.id === fork.nodeId)
  if (listed) return listed
  return {
    id: fork.nodeId,
    branch: fork.branch,
    seq: 0,
    message: fork.message,
    timeMs: fork.timeMs,
    kind: 'native',
    restorable: false,
    sessionId: fork.sessionId,
    ...(fork.parentId ? { parentId: fork.parentId } : {}),
    ...(fork.baseSha ? { gitSha: fork.baseSha } : {}),
  }
}

type WaitOutcome = 'idle' | 'left' | 'timeout'

/**
 * Wait for the given conversations to finish, without interrupting them.
 *
 * Aborts as soon as the user switches to another project — the fork stays in
 * the sidebar and is picked up on the next visit instead of stealing the turn.
 */
async function waitForIdle(sessionIds: string[], projectId: string): Promise<WaitOutcome> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (activeProjectId() !== projectId) return 'left'
    const state = deps?.getState()
    const live = sessionIds.some((id) => Boolean(state?.runsBySession[id]))
    if (!live) return 'idle'
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS))
  }
  return 'timeout'
}

/** Whether the node-tree workspace is showing this project (for the UI). */
export function nodeTreeShows(projectId: string): boolean {
  return nodeTreeUi().projectId === projectId
}
