// TUI host API — session plan, goal and parallel-task routes.
import type { PlanStage, PlanTodoStatus, SessionPlan, SessionPlanStatus } from '@waw/shared-types'
import type { ParallelTask as TuiParallelTask } from '../parallel-types'
import type { TuiRunTarget } from '../tui-types'
import { getTuiHostBase, post } from '../tui-host-transport'

/** Resolved per call: the shell may move the port after the first probe. */
const base = (): string => getTuiHostBase()

/** The active plan, or null when there is none / the module is off (503). */
export async function tuiPlanRead(sessionId: string): Promise<SessionPlan | null> {
  try {
    const res = await fetch(`${base()}/plan?sessionId=${encodeURIComponent(sessionId)}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; plan?: SessionPlan | null }
    return data.ok ? (data.plan ?? null) : null
  } catch {
    return null
  }
}

export interface TuiPlanMutationResult {
  ok: boolean
  plan?: SessionPlan | null
  message?: string
}

/** Add a top-level task, a sub-task, or a group (= sub-plan heading). */
export async function tuiPlanAddTodo(input: {
  sessionId: string
  title: string
  parentId?: string
  kind?: 'task' | 'group'
  stage?: PlanStage
  mustComplete?: boolean
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/todo', { ...input, op: 'add' })
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiPlanUpdateTodo(input: {
  sessionId: string
  todoId: string
  title?: string
  status?: PlanTodoStatus
  stage?: PlanStage
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/todo', { ...input, op: 'update' })
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiPlanDeleteTodo(input: {
  sessionId: string
  todoId: string
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/todo', { ...input, op: 'delete' })
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiPlanSetStatus(input: {
  sessionId: string
  status: SessionPlanStatus
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/status', input)
  return { ok: r.ok, plan: r.plan, message: r.message }
}
/** Run `prompt` in its own child conversation under `parentId`. */
export async function tuiCreateParallel(input: {
  parentId: string
  prompt: string
  modelId?: string
  reasoningEffort?: string
  /** A `/btw` temporary conversation rather than a delegated task. */
  aside?: boolean
  /** The card's name (the command the person typed), not the hidden prompt. */
  title?: string
  /**
   * The endpoint the child must use. The parent's run names its own target, so
   * a host whose config has no provider for that model would otherwise answer
   * the child with the stub.
   */
  target?: TuiRunTarget
}): Promise<{ ok: boolean; id?: string; message?: string }> {
  const { aside, target, ...rest } = input
  const r = await post<{ ok: boolean; id?: string; message?: string }>('/parallel', {
    ...rest,
    ...(target ?? {}),
    ...(aside ? { mode: 'aside' } : {}),
  })
  return { ok: r.ok, ...(r.id ? { id: r.id } : {}), ...(r.message ? { message: r.message } : {}) }
}

export async function tuiFetchParallel(parentId: string): Promise<TuiParallelTask[]> {
  try {
    const res = await fetch(`${base()}/parallel?${new URLSearchParams({ parentId }).toString()}`)
    if (!res.ok) return []
    const data = (await res.json()) as { tasks?: TuiParallelTask[] }
    return Array.isArray(data.tasks) ? data.tasks : []
  } catch {
    return []
  }
}

export async function tuiFetchParallelOne(childId: string): Promise<TuiParallelTask | null> {
  try {
    const res = await fetch(`${base()}/parallel/one?${new URLSearchParams({ childId }).toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { task?: TuiParallelTask }
    return data.task ?? null
  } catch {
    return null
  }
}

export async function tuiCancelParallel(childId: string): Promise<boolean> {
  const r = await post('/parallel/cancel', { childId })
  return r.ok
}

export async function tuiSeenParallel(childId: string): Promise<boolean> {
  const r = await post('/parallel/seen', { childId })
  return r.ok
}

export async function tuiRemoveParallel(childId: string): Promise<boolean> {
  const r = await post('/parallel/remove', { childId })
  return r.ok
}

/**
 * Every child this host holds, across parents.
 *
 * The per-parent listing is what the tray uses once a conversation is open; this
 * is what a client needs right after connecting, when it does not yet know which
 * parents have children. Loaded states only: a child that was never hydrated is
 * still reachable through its parent.
 */
export async function tuiFetchAllParallel(): Promise<TuiParallelTask[]> {
  try {
    const res = await fetch(`${base()}/parallel/all`)
    if (!res.ok) return []
    const data = (await res.json()) as { ok?: boolean; tasks?: unknown }
    return data.ok && Array.isArray(data.tasks) ? (data.tasks as TuiParallelTask[]) : []
  } catch {
    return []
  }
}

/**
 * The goal of one conversation, read on demand.
 *
 * The host pushes a snapshot to a new connection, but a client that reconnects
 * later (or missed the frame) has no way to ask otherwise — the control routes
 * all mutate.
 */
export async function tuiGoalRead(
  sessionId: string,
): Promise<{ ok: boolean; goal?: unknown; message?: string }> {
  try {
    const res = await fetch(`${base()}/goal?sessionId=${encodeURIComponent(sessionId)}`)
    const data = (await res.json()) as { ok?: boolean; goal?: unknown; message?: string }
    return {
      ok: data.ok === true,
      ...(data.goal !== undefined ? { goal: data.goal } : {}),
      ...(data.message ? { message: data.message } : {}),
    }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : '本机 host 未响应' }
  }
}
export type TuiGoalAction = 'pause' | 'resume' | 'activate' | 'clear'

/**
 * A goal control, plus the turn the host wants run afterwards.
 *
 * The host does not start that turn itself: a run with no client-side claim
 * duplicates its blocks in the transcript. It names the prompt and the caller
 * sends it through `/run`, where `startHostTurn` can account for it.
 */
export async function tuiGoalControl(
  action: TuiGoalAction,
  sessionId: string,
): Promise<{
  ok: boolean
  goal?: unknown
  message?: string
  followUp?: { prompt: string; display: string }
}> {
  return post<{ goal?: unknown; followUp?: { prompt: string; display: string } }>('/goal', {
    action,
    sessionId,
  })
}

/**
 * Record the objective the user just asked for, before the clarify turn runs.
 *
 * The capsule is the only place a goal is visible while it is being clarified,
 * and it can only draw a goal that exists. A refused set is not fatal: the
 * model's own `cmd::goal::update` still creates the record later, so the turn
 * proceeds either way and the error is dropped rather than blocking the send.
 */
export async function tuiGoalSet(
  objective: string,
  sessionId?: string,
): Promise<{ ok: boolean; goal?: unknown; message?: string }> {
  return post<{ goal?: unknown }>('/goal', {
    action: 'set',
    objective,
    ...(sessionId ? { sessionId } : {}),
  })
}
export type TuiPlanAction = 'pause' | 'resume' | 'done' | 'clear'

/** `/plan pause|resume|done|clear` — the host's plan routes map these to PlanStatus. */
export async function tuiPlanStatus(
  action: TuiPlanAction,
  sessionId: string,
): Promise<{ ok: boolean; plan?: unknown; message?: string }> {
  const status =
    action === 'pause'
      ? 'paused'
      : action === 'resume'
        ? 'active'
        : action === 'clear'
          ? 'cleared'
          : action
  return post<{ plan?: unknown }>('/plan/status', { status, sessionId })
}

/** `/plan <目标>` — create a plan without a model turn, like the web command. */
export async function tuiPlanCreate(
  objective: string,
  kind: 'project' | 'feature' | 'problem' | undefined,
  sessionId: string,
): Promise<{ ok: boolean; plan?: unknown; message?: string }> {
  return post<{ plan?: unknown }>('/plan/create', {
    objective,
    ...(kind ? { kind } : {}),
    sessionId,
  })
}
