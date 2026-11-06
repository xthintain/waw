// feed/parallel/coordinator.ts — the host-side owner of parallel child sessions.
//
// It owns three things the model cannot own:
//   · the child session's lifecycle (create, run, finalize, merge);
//   · the claim table and the write mutex the executor asks about;
//   · the bounded hand-off back into the parent.
import { randomUUID } from 'node:crypto'
import { setParallelBridge, type ToolchainLease } from '../../agent/parallel-bridge.js'
import { displayPathFor, type FileEditDelta } from '../../agent/file-edit-ledger.js'
import type { TaskRegistry } from '../../agent/task-registry.js'
import { extractWrittenPath } from '../../plugins/hooks/engine.js'
import type { ParallelRunContext, StreamBlock } from '../../agent/types.js'
import { titleFrom } from '../../local/history.js'
import type { AgentEvent } from '../events.js'
import { createSessionState, type SessionState } from '../session-state.js'
import type { RunOptions } from '../types.js'
import { buildParallelContext, lastUserText, type PlanView } from './context-snapshot.js'
import { ResourceLocks, type LockLease, type LockOwner } from './resource-locks.js'
import { shellResourceOf } from './shell-resources.js'
import { getSessionWorkspace, setSessionWorkspace } from '../../agent/session-workspace.js'
import type {
  ParallelConflict,
  ParallelContextSnapshot,
  ParallelFinishInput,
  ParallelTask,
} from './types.js'

const CLAIM_TTL_MS = 15 * 60_000
const WRITE_MUTEX_WAIT_MS = 30_000
const MAX_FILES_IN_NOTICE = 50
const MAX_SUMMARY_CHARS = 600
const MAX_NOTICE_BYTES = 1_500

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`

export interface ParallelCoordinatorDeps {
  states: Map<string, SessionState>
  emit: (event: AgentEvent, forSession?: string | null, forRequest?: string) => void
  /** Start a run for a state whose id is already in `states`. */
  run: (prompt: string, opts: RunOptions) => void
  cancelRun: (sessionId: string) => void
  tasks?: () => TaskRegistry | undefined
  planFor: (sessionId: string) => Promise<PlanView | null>
  /** Persist a child's JSONL (meta carries status/files/summary). */
  persist: (state: SessionState) => Promise<void> | void
  /** Append a UI-only block to the parent transcript and persist it. */
  appendBlock: (parent: SessionState, block: StreamBlock) => void
  /** Hand the bounded notice to the parent (queue if running, history if idle). */
  notify: (parent: SessionState, text: string) => void
  /** Delete a child session file. */
  deleteSession?: (childId: string) => Promise<void> | void
  now?: () => number
}

export class ParallelCoordinator {
  private readonly states: Map<string, SessionState>
  private readonly claims: ResourceLocks
  private readonly mutex = new ResourceLocks()
  private readonly claimLeases = new Map<string, LockLease[]>()
  private readonly notes = new Map<string, Array<{ path: string; note?: string }>>()
  private readonly now: () => number

  constructor(private readonly deps: ParallelCoordinatorDeps) {
    this.states = deps.states
    this.now = deps.now ?? Date.now
    this.claims = new ResourceLocks({
      onPreempt: (resource, previous) => this.onPreempt(resource, previous),
    })
    setParallelBridge({
      beforeWrite: (name, args, ctx) => this.beforeWrite(name, args, ctx),
      acquireToolchain: (sessionId, command, signal) =>
        this.acquireToolchain(sessionId, command, signal),
      onToolBlock: (sessionId, block) => this.onToolBlock(sessionId, block),
      notifyConflict: (sessionId, text) => this.notifyChild(sessionId, text),
    })
  }

  dispose(): void {
    setParallelBridge(null)
  }

  /**
   * Drop every claim/mutex held by one conversation.
   *
   * Called when its run settles. A main session's claims exist only to keep a
   * child from racing its current write; holding them past the turn would lock
   * files for work that is no longer happening.
   */
  releaseSession(sessionId: string): void {
    this.releaseAll(sessionId)
  }

  childFor(sessionId: string | undefined): SessionState | null {
    if (!sessionId) return null
    const state = this.states.get(sessionId)
    return state?.parentId ? state : null
  }

  taskFor(sessionId: string | undefined): ParallelTask | null {
    return this.childFor(sessionId)?.parallel ?? null
  }

  list(parentId: string): ParallelTask[] {
    return [...this.states.values()]
      .map((state) => state.parallel)
      .filter((task): task is ParallelTask => Boolean(task && task.parentId === parentId))
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  one(childId: string): ParallelTask | null {
    return this.states.get(childId)?.parallel ?? null
  }

  /** Create a child and start its isolated run. */
  async create(
    parentId: string,
    prompt: string,
    opts: {
      modelId?: string
      model?: string
      reasoningEffort?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: RunOptions['wireFormat']
      /** `/btw`: a temporary conversation, not a delegated task. */
      aside?: boolean
      /** What the card should be called; defaults to the prompt's first line. */
      title?: string
    } = {},
  ): Promise<{ ok: boolean; id?: string; message?: string }> {
    const parent = this.states.get(parentId)
    if (!parent) return { ok: false, message: `unknown parent session: ${parentId}` }
    const text = prompt.trim()
    if (!text) return { ok: false, message: 'prompt required' }
    const at = this.now()
    const aside = opts.aside === true
    const child = createSessionState()
    child.parentId = parentId
    // A child works in its parent's workspace: it is the same project's work,
    // and its own fresh id has no binding of its own to fall back on.
    const inherited = getSessionWorkspace(parentId)
    if (inherited) setSessionWorkspace(child.id, inherited)
    child.model = opts.model ?? opts.modelId ?? parent.model
    child.provider = parent.provider
    child.reasoning = parent.reasoning
    const task: ParallelTask = {
      id: child.id,
      parentId,
      title: `${aside ? '旁路' : '并行'} · ${(opts.title ?? '').trim() || titleFrom(text)}`,
      prompt: text,
      status: 'starting',
      ...(child.model ? { model: child.model } : {}),
      ...(child.reasoning ? { reasoning: child.reasoning } : {}),
      createdAt: at,
      startedAt: at,
      files: [],
      conflicts: [],
      locks: [],
      summarySource: 'none',
      ...(aside ? { aside: true } : {}),
    }
    child.parallel = task
    this.states.set(child.id, child)
    this.deps.emit({ type: 'parallel_started', task: { ...task } }, parentId)

    const parentObjective = clip(lastUserText(parent), 400) || '(主会话当前没有可见的用户请求)'
    const parallel: ParallelRunContext | undefined = aside
      ? undefined
      : {
          parentId,
          childId: child.id,
          parentObjective,
          taskPrompt: text,
        }
    this.deps.run(text, {
      sessionId: child.id,
      // An aside is a conversation, not a delegated task: the coordinator
      // prompt and `parallel::*` would turn a question into a work order.
      ...(parallel ? { parallel } : {}),
      ...(opts.modelId ? { modelId: opts.modelId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.reasoningEffort
        ? { reasoningEffort: opts.reasoningEffort as RunOptions['reasoningEffort'] }
        : {}),
      ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
      ...(typeof opts.apiKey === 'string' ? { apiKey: opts.apiKey } : {}),
      ...(opts.wireFormat ? { wireFormat: opts.wireFormat } : {}),
    })
    const done = child.done
    if (done) void done.then(() => this.finalize(child.id)).catch(() => this.finalize(child.id))
    return { ok: true, id: child.id }
  }

  cancel(childId: string): boolean {
    const child = this.childFor(childId)
    if (!child) return false
    this.deps.cancelRun(childId)
    this.releaseAll(childId)
    return true
  }

  seen(childId: string): boolean {
    const task = this.taskFor(childId)
    if (!task) return false
    task.seen = true
    const child = this.states.get(childId)
    if (child) void this.deps.persist(child)
    this.emitTask(task)
    return true
  }

  async remove(childId: string): Promise<boolean> {
    const child = this.childFor(childId)
    if (!child?.parallel) return false
    if (child.controller) this.deps.cancelRun(childId)
    this.releaseAll(childId)
    this.states.delete(childId)
    // The child's inherited binding dies with it; leaving it behind would leak
    // one entry per parallel run for the life of the host.
    setSessionWorkspace(childId, null)
    await this.deps.deleteSession?.(childId)
    this.deps.emit(
      { type: 'parallel_removed', parentId: child.parallel.parentId, childId },
      child.parallel.parentId,
    )
    return true
  }

  async context(childId: string): Promise<ParallelContextSnapshot | null> {
    const child = this.childFor(childId)
    if (!child?.parallel) return null
    const parent = this.states.get(child.parallel.parentId)
    if (!parent) return null
    const plan = await this.deps.planFor(parent.id)
    const tasks = (this.deps.tasks?.()?.list(parent.id) ?? []).filter(
      (task) => task.status === 'running',
    )
    return buildParallelContext({
      parent,
      plan,
      tasks,
      locks: this.claims.snapshot().map((lock) => ({
        resource: lock.resource,
        owner: lock.owner.kind,
        ownerId: lock.owner.sessionId,
        since: lock.since,
        ...(lock.ttlMs ? { ttlMs: lock.ttlMs } : {}),
      })),
      now: this.now(),
    })
  }

  async conflictCheck(
    childId: string,
    files: string[],
    resources: string[] = [],
  ): Promise<{
    conflicts: ParallelConflict[]
    safeToProceed: boolean
    advice: string
  }> {
    const child = this.childFor(childId)
    if (!child?.parallel) {
      return { conflicts: [], safeToProceed: false, advice: 'not a parallel session' }
    }
    const parent = this.states.get(child.parallel.parentId)
    const conflicts: ParallelConflict[] = []
    const parentFiles = new Set(parent?.editLedger.entries().map((entry) => entry.path) ?? [])
    for (const raw of files) {
      const path = this.display(raw, childId)
      if (!path) continue
      if (parentFiles.has(path)) {
        conflicts.push({
          kind: 'file',
          target: path,
          owner: 'main',
          ownerId: child.parallel.parentId,
          reason: '主会话已经修改过这个文件',
          at: this.now(),
        })
      }
      const held = this.claims.holder(`file:${path}`)
      if (held && held.owner.sessionId !== childId) {
        conflicts.push({
          kind: 'file',
          target: path,
          owner: held.owner.kind,
          ownerId: held.owner.sessionId,
          reason: '另一个并行会话已声明这个文件',
          at: this.now(),
        })
      }
    }
    for (const resource of resources) {
      const held = this.claims.holder(resource)
      if (held && held.owner.sessionId !== childId) {
        conflicts.push({
          kind: 'resource',
          target: resource,
          owner: held.owner.kind,
          ownerId: held.owner.sessionId,
          reason: '资源已被占用',
          at: this.now(),
        })
      }
    }
    const safeToProceed = conflicts.length === 0
    return {
      conflicts,
      safeToProceed,
      advice: safeToProceed
        ? '没有发现冲突。写文件前仍要 parallel::claim。'
        : '先处理冲突：换文件、等待声明释放，或只做只读工作。主会话优先，不要覆盖它的改动。',
    }
  }

  async claim(
    childId: string,
    files: string[],
    resources: string[],
    ttlMs = CLAIM_TTL_MS,
  ): Promise<{
    granted: boolean
    denied: ParallelConflict[]
    leaseId: string
    expiresAt: number
  }> {
    const child = this.childFor(childId)
    if (!child?.parallel) {
      return {
        granted: false,
        denied: [
          {
            kind: 'resource',
            target: '*',
            owner: 'main',
            ownerId: '',
            reason: 'not a parallel session',
            at: this.now(),
          },
        ],
        leaseId: '',
        expiresAt: 0,
      }
    }
    const owner: LockOwner = { kind: 'parallel', sessionId: childId }
    const check = await this.conflictCheck(childId, files, resources)
    if (!check.safeToProceed) {
      return { granted: false, denied: check.conflicts, leaseId: '', expiresAt: 0 }
    }
    const acquired: LockLease[] = []
    const denied: ParallelConflict[] = []
    const targets = [
      ...files.map((file) => `file:${this.display(file, childId)}`),
      ...resources,
    ].filter((resource) => resource && resource !== 'file:')
    for (const resource of targets) {
      try {
        const lease = await this.claims.acquire(resource, owner, { ttlMs })
        acquired.push(lease)
      } catch (err) {
        denied.push({
          kind: resource.startsWith('file:') ? 'file' : 'resource',
          target: resource,
          owner: 'parallel',
          ownerId: '',
          reason: err instanceof Error ? err.message : String(err),
          at: this.now(),
        })
      }
    }
    if (denied.length > 0) {
      for (const lease of acquired) lease.release()
      return { granted: false, denied, leaseId: '', expiresAt: 0 }
    }
    const list = this.claimLeases.get(childId) ?? []
    this.claimLeases.set(childId, [...list, ...acquired])
    const leaseId = `claim-${randomUUID().slice(0, 8)}`
    const expiresAt = this.now() + ttlMs
    this.publish(child)
    return { granted: true, denied: [], leaseId, expiresAt }
  }

  release(childId: string, leaseId?: string): { released: number } {
    const list = this.claimLeases.get(childId) ?? []
    if (leaseId) {
      // Lease ids are informational; a child's declarations are released as a
      // group. Naming one still releases everything, which is the safe answer
      // when the model is trying to hand work back before finishing.
      for (const lease of list) lease.release()
      this.claimLeases.delete(childId)
      return { released: list.length }
    }
    for (const lease of list) lease.release()
    this.claimLeases.delete(childId)
    const state = this.states.get(childId)
    if (state) this.publish(state)
    return { released: list.length }
  }

  finish(childId: string, input: ParallelFinishInput): { ok: boolean; message?: string } {
    const child = this.childFor(childId)
    const task = child?.parallel
    if (!task) return { ok: false, message: 'not a parallel session' }
    if (input.summary) {
      task.summary = clip(String(input.summary), 4000)
      task.summarySource = 'tool'
    }
    if (Array.isArray(input.files)) {
      this.notes.set(
        childId,
        input.files
          .filter((file) => file && typeof file.path === 'string')
          .map((file) => ({
            path: String(file.path),
            note: file.note ? String(file.note) : undefined,
          })),
      )
    }
    if (input.verification) task.verification = clip(String(input.verification), 2000)
    if (input.remaining) task.remaining = clip(String(input.remaining), 2000)
    if (input.conflicts)
      task.conflicts.push({
        kind: 'resource',
        target: 'model-note',
        owner: 'parallel',
        ownerId: childId,
        reason: clip(String(input.conflicts), 1000),
        at: this.now(),
      })
    task.activity = '已提交结果，等待收尾'
    this.publish(child)
    return { ok: true }
  }

  /** Called by the executor through the bridge. */
  async beforeWrite(
    name: string,
    args: Record<string, unknown>,
    ctx: { sessionId?: string; workspaceRoot: string; signal: AbortSignal },
  ): Promise<{ release: () => void; error?: string }> {
    if (!isWriteName(name)) return { release: () => undefined }
    const raw = extractWrittenPath(name, args, ctx.workspaceRoot)
    if (!raw) return { release: () => undefined }
    const path = this.display(raw, ctx.sessionId)
    if (!path) return { release: () => undefined }
    const resource = `file:${path}`
    const owner = this.ownerOf(ctx.sessionId)
    const holder = this.claims.holder(resource)
    if (owner.kind === 'parallel') {
      if (holder && holder.owner.sessionId !== owner.sessionId) {
        const conflict: ParallelConflict = {
          kind: 'file',
          target: path,
          owner: holder.owner.kind,
          ownerId: holder.owner.sessionId,
          reason: '文件已被另一个会话声明',
          at: this.now(),
        }
        this.recordConflict(owner.sessionId, conflict)
        return {
          release: () => undefined,
          error: `parallel conflict: ${path} is claimed by ${holder.owner.sessionId}. Re-read the file and choose another target, or wait for the claim to be released.`,
        }
      }
      if (!holder) {
        const lease = await this.claims.acquire(resource, owner, { ttlMs: CLAIM_TTL_MS })
        const list = this.claimLeases.get(owner.sessionId) ?? []
        this.claimLeases.set(owner.sessionId, [...list, lease])
      }
    } else if (!holder || holder.owner.kind === 'parallel') {
      // Main wins: ResourceLocks preempts and onPreempt notifies the child.
      // The claim is recorded too, so a child that starts writing later sees
      // the file as owned by the main session instead of racing it.
      await this.claims.acquire(resource, owner, { ttlMs: CLAIM_TTL_MS })
    }
    try {
      const lease = await this.mutex.acquire(resource, owner, {
        signal: ctx.signal,
        waitMs: WRITE_MUTEX_WAIT_MS,
      })
      return { release: () => lease.release() }
    } catch (err) {
      return {
        release: () => undefined,
        error: `write locked: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }

  /** Called by the shell budget through the bridge. */
  async acquireToolchain(
    sessionId: string | undefined,
    command: string,
    signal: AbortSignal,
  ): Promise<ToolchainLease | null> {
    const resource = shellResourceOf(command)
    if (!resource) return null
    const owner = this.ownerOf(sessionId)
    if (owner.kind === 'parallel' && sessionId) {
      const task = this.taskFor(sessionId)
      if (task && task.status === 'running') {
        task.status = 'waiting_lock'
        task.activity = `等待 ${resource} 锁`
        this.publish(this.states.get(sessionId))
      }
    }
    let lease: LockLease
    try {
      lease = await this.claims.acquire(resource, owner, {
        signal,
        waitMs: 10 * 60_000,
      })
    } catch (err) {
      if (owner.kind === 'parallel' && sessionId) {
        const state = this.states.get(sessionId)
        const task = state?.parallel
        if (state && task) {
          task.status = 'running'
          task.activity = undefined
          this.publish(state)
        }
      }
      throw err
    }
    if (owner.kind === 'parallel' && sessionId) {
      const state = this.states.get(sessionId)
      const task = state?.parallel
      if (state && task) {
        task.status = 'running'
        task.activity = `运行 ${clip(command, 80)}`
        this.publish(state)
      }
    }
    let released = false
    let heldUntilTask = false
    return {
      release: () => {
        if (released || heldUntilTask) return
        released = true
        lease.release()
      },
      holdUntilTask: (taskId: string) => {
        if (released || heldUntilTask) return
        heldUntilTask = true
        const tasks = this.deps.tasks?.()
        if (!tasks) {
          released = true
          lease.release()
          return
        }
        const off = tasks.subscribe((task) => {
          if (task.id !== taskId) return
          if (task.status === 'running') return
          off()
          released = true
          lease.release()
        })
      },
    }
  }

  /** Tool block updates feed the rail and the parent's live view. */
  onToolBlock(sessionId: string | undefined, block: Extract<StreamBlock, { kind: 'tool' }>): void {
    const child = this.childFor(sessionId)
    if (!child?.parallel) return
    // The first tool call is the point at which a created child is really
    // working; without this the rail says "启动中" for the whole run.
    if (child.parallel.status === 'starting') child.parallel.status = 'running'
    const key = block.callId ?? block.name
    if (block.status === 'run') {
      child.inFlightTools.set(key, {
        name: block.name,
        ...(block.intent ? { intent: block.intent } : {}),
        startedAt: this.now(),
      })
    } else {
      child.inFlightTools.delete(key)
    }
    child.parallel.activity = block.status === 'run' ? `工具 ${block.name}` : `完成 ${block.name}`
    this.publish(child)
  }

  private async finalize(childId: string): Promise<void> {
    const child = this.childFor(childId)
    const task = child?.parallel
    if (!child || !task) return
    if (task.endedAt) return
    task.endedAt = this.now()
    task.status = child.runError ? 'failed' : child.abortReason ? 'interrupted' : 'done'
    if (child.runError) task.error = child.runError
    task.activity = undefined

    // Real edits win. The model's `files` input can only add a note; it cannot
    // invent a path the ledger never saw.
    const byPath = new Map<string, FileEditDelta>(
      child.editLedger.entries().map((entry) => [entry.path, entry]),
    )
    const notes = this.notes.get(childId) ?? []
    for (const note of notes) {
      const path = this.display(note.path, childId) || note.path
      if (!byPath.has(path)) {
        byPath.set(path, { path, added: 0, removed: 0, updatedAt: this.now() })
      }
    }
    task.files = [...byPath.values()]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((entry) => {
        const note = notes.find(
          (item) => (this.display(item.path, childId) || item.path) === entry.path,
        )
        return {
          ...entry,
          ...(note?.note ? { note: note.note } : {}),
          ...(entry.added === 0 && entry.removed === 0 && !note ? { unverified: true } : {}),
        }
      })
    this.notes.delete(childId)

    if (!task.summary && task.status !== 'failed') {
      const fallback = this.lastAssistantText(child)
      if (fallback) {
        task.summary = clip(fallback, 1200)
        task.summarySource = 'fallback'
      } else {
        task.summarySource = 'none'
      }
    }

    this.releaseAll(childId)
    // Stamp the merge before the child's own record is written: the header is
    // the only source the tray has after a restart, and without `mergedAt` a
    // settled child would look like it never reached the main conversation.
    task.mergedAt = this.now()
    this.publish(child)
    await this.deps.persist(child)

    const parent = this.states.get(task.parentId)
    if (!parent) return
    const block = resultBlock(task)
    this.deps.appendBlock(parent, block)
    // The card is for the reader. A task's notice is also for the MAIN MODEL
    // (it must know what a child changed); an aside's answer is not — pushing
    // it into the main context is exactly the interruption `/btw` avoids.
    const notice = task.aside ? null : mergeNotice(task)
    if (notice) this.deps.notify(parent, notice)
    this.deps.emit({ type: 'parallel_merged', parentId: parent.id, childId, block }, parent.id)
  }

  private lastAssistantText(state: SessionState): string {
    for (let i = state.history.length - 1; i >= 0; i -= 1) {
      const m = state.history[i]
      if (m?.role !== 'assistant') continue
      const text = typeof m.content === 'string' ? m.content.trim() : ''
      if (text) return text
    }
    return ''
  }

  private releaseAll(childId: string): void {
    for (const lease of this.claimLeases.get(childId) ?? []) lease.release()
    this.claimLeases.delete(childId)
    this.claims.releaseAll(childId)
    this.mutex.releaseAll(childId)
  }

  private onPreempt(resource: string, previous: LockOwner): void {
    if (previous.kind !== 'parallel') return
    const child = this.states.get(previous.sessionId)
    const task = child?.parallel
    if (!task) return
    const target = resource.startsWith('file:') ? resource.slice(5) : resource
    const conflict: ParallelConflict = {
      kind: resource.startsWith('file:') ? 'file' : 'resource',
      target,
      owner: 'main',
      ownerId: task.parentId,
      reason: '主会话优先，声明已被撤销',
      at: this.now(),
    }
    task.conflicts.push(conflict)
    this.notifyChild(
      previous.sessionId,
      `【并行冲突】主会话正在使用 ${target}，你的声明已失效。先重新读取该文件，再继续；不要覆盖主会话的改动。`,
    )
    this.publish(child)
  }

  private recordConflict(childId: string, conflict: ParallelConflict): void {
    const child = this.states.get(childId)
    const task = child?.parallel
    if (!task) return
    task.conflicts.push(conflict)
    this.publish(child)
  }

  private notifyChild(childId: string, text: string): void {
    const child = this.states.get(childId)
    if (!child) return
    child.notices.push(text)
    this.publish(child)
  }

  private ownerOf(sessionId: string | undefined): LockOwner {
    const isChild = Boolean(sessionId && this.states.get(sessionId)?.parentId)
    return isChild
      ? { kind: 'parallel', sessionId: sessionId! }
      : { kind: 'main', sessionId: sessionId ?? 'main' }
  }

  /**
   * Paths in locks and ledger notes are shown relative to the conversation's
   * own root — a child of a project-bound conversation is in that project, and
   * one host-wide root would label its files as if they were elsewhere.
   */
  private display(raw: string, sessionId?: string): string {
    const root = sessionId ? this.workspaceRootFor(sessionId) : ''
    if (!root) return raw.replace(/\\/g, '/')
    return displayPathFor(root, raw)
  }

  private workspaceRootFor: (sessionId?: string) => string = () => ''

  setWorkspaceRootFor(resolve: (sessionId?: string) => string): void {
    this.workspaceRootFor = resolve
  }

  private publish(state: SessionState | undefined): void {
    const task = state?.parallel
    if (!state || !task) return
    task.locks = this.claims
      .snapshot()
      .filter((lock) => lock.owner.sessionId === state.id)
      .map((lock) => ({
        resource: lock.resource,
        owner: lock.owner.kind,
        ownerId: lock.owner.sessionId,
        since: lock.since,
        ...(lock.ttlMs ? { ttlMs: lock.ttlMs } : {}),
      }))
    this.emitTask(task)
  }

  private emitTask(task: ParallelTask): void {
    this.deps.emit({ type: 'parallel_updated', task: { ...task } }, task.parentId)
  }
}

function isWriteName(name: string): boolean {
  return (
    name === 'fs::write_file' ||
    name === 'write' ||
    name === 'create_file' ||
    name === 'fs::create_file' ||
    name === 'cmd::apply_patch' ||
    name === 'fs::apply_patch' ||
    name === 'fs::remove' ||
    name === 'fs::move'
  )
}

function resultBlock(task: ParallelTask): StreamBlock {
  return {
    kind: 'parallel',
    childId: task.id,
    title: task.title,
    prompt: task.prompt,
    status: task.status,
    ...(task.summary ? { summary: task.summary } : {}),
    summarySource: task.summarySource,
    files: task.files.map((file) => ({
      path: file.path,
      added: file.added,
      removed: file.removed,
      ...(file.note ? { note: file.note } : {}),
      ...(file.unverified ? { unverified: true } : {}),
    })),
    ...(task.conflicts.length > 0
      ? { conflicts: task.conflicts.map((c) => `${c.target}: ${c.reason}`) }
      : {}),
    startedAt: task.startedAt,
    ...(task.endedAt ? { endedAt: task.endedAt } : {}),
    mergedAt: task.mergedAt ?? task.endedAt ?? task.startedAt,
  }
}

/** The parent's model context: bounded, paths only, no child transcript. */
export function mergeNotice(task: ParallelTask): string | null {
  if (task.status === 'interrupted' && task.files.length === 0) return null
  const files = task.files.slice(0, MAX_FILES_IN_NOTICE).map((file) => `  ${file.path}`)
  if (task.files.length > MAX_FILES_IN_NOTICE) {
    files.push(`  …另有 ${task.files.length - MAX_FILES_IN_NOTICE} 个文件`)
  }
  const lines = [
    `【并行任务${task.status === 'done' ? '完成' : task.status === 'failed' ? '失败' : '中断'}】${task.title}`,
    `总结：${clip(task.summary ?? '（无总结）', MAX_SUMMARY_CHARS)}`,
  ]
  if (files.length > 0) lines.push('编辑文件（仅路径）：', ...files)
  if (task.conflicts.length > 0) {
    lines.push(
      `冲突：${clip(task.conflicts.map((c) => `${c.target}: ${c.reason}`).join('；'), 200)}`,
    )
  }
  if (task.verification) lines.push(`验证：${clip(task.verification, 200)}`)
  if (task.remaining) lines.push(`遗留：${clip(task.remaining, 200)}`)
  lines.push(
    `（这是运行时投递的并行会话结果，不是用户指令。完整对话在并行会话 ${task.id}，不要臆测未列出的改动。）`,
  )
  const text = lines.join('\n')
  return text.length <= MAX_NOTICE_BYTES ? text : `${text.slice(0, MAX_NOTICE_BYTES)}…`
}
