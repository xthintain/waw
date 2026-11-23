/**
 * Per-node progress for a run.
 *
 * The shape mirrors the web agent's `WorkflowNodeProgress` so the desktop rail can
 * render either runtime with one component: node id, class type, status, and the
 * error that stopped it. `skipped` is what the rest of the order becomes once one
 * node fails — the run is over, not partially interesting.
 */
import type { WorkflowPrompt } from './types.js'

export type NodeRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export interface NodeProgress {
  id: string
  classType: string
  status: NodeRunStatus
  startedAt?: string
  endedAt?: string
  error?: string
}

/**
 * A row inside a node's own work (AgentDag units).
 *
 * Graph nodes count 9 for a design run; the thing the user cares about is
 * "实现 3/7". These rows are nested under the AgentDag node and become the
 * run's progress basis while the node is active.
 */
export interface SubProgressRow {
  id: string
  parentId: string
  label?: string
  role?: 'unit' | 'integration'
  status: NodeRunStatus
  attempts?: number
  startedAt?: string
  endedAt?: string
  error?: string
}

export type ProgressBasis = 'graph' | 'subnodes'

export interface ProgressSnapshot {
  nodes: NodeProgress[]
  subProgress?: SubProgressRow[]
  progressBasis?: ProgressBasis
  currentNodeId?: string
  progress: { done: number; total: number }
}

const TERMINAL = new Set<NodeRunStatus>(['completed', 'failed', 'skipped'])

export function computeProgress(nodes: NodeProgress[]): { done: number; total: number } {
  return { done: nodes.filter((n) => TERMINAL.has(n.status)).length, total: nodes.length }
}

function snapshot(nodes: NodeProgress[], currentNodeId?: string): ProgressSnapshot {
  return {
    nodes,
    ...(currentNodeId !== undefined ? { currentNodeId } : {}),
    progress: computeProgress(nodes),
  }
}

/**
 * Attach sub-progress rows and make them the displayed progress.
 *
 * Integration is shown as a row but excluded from the unit count: "实现 7/7"
 * must not turn into "7/8" merely because the final wiring step started.
 */
export function withSubProgress(
  snapshot: ProgressSnapshot,
  subProgress: readonly SubProgressRow[],
): ProgressSnapshot {
  if (subProgress.length === 0) return snapshot
  const units = subProgress.filter((row) => row.role !== 'integration')
  const counted = units.length > 0 ? units : subProgress
  return {
    ...snapshot,
    subProgress: [...subProgress],
    progressBasis: 'subnodes',
    progress: {
      done: counted.filter((row) => TERMINAL.has(row.status)).length,
      total: counted.length,
    },
  }
}

function patch(
  nodes: NodeProgress[],
  nodeId: string,
  change: Partial<NodeProgress>,
): NodeProgress[] {
  const next = nodes.map((n) => ({ ...n }))
  const idx = next.findIndex((n) => n.id === nodeId)
  if (idx >= 0) next[idx] = { ...next[idx]!, ...change }
  return next
}

export function createInitialProgress(
  order: readonly string[],
  prompt: WorkflowPrompt,
): NodeProgress[] {
  return order.map((id) => ({
    id,
    classType: prompt[id]?.class_type ?? '',
    status: 'pending' as const,
  }))
}

export function markNodeRunning(nodes: NodeProgress[], nodeId: string): ProgressSnapshot {
  return snapshot(
    patch(nodes, nodeId, { status: 'running', startedAt: new Date().toISOString() }),
    nodeId,
  )
}

export function markNodeCompleted(nodes: NodeProgress[], nodeId: string): ProgressSnapshot {
  return snapshot(patch(nodes, nodeId, { status: 'completed', endedAt: new Date().toISOString() }))
}

export function markNodeFailed(
  nodes: NodeProgress[],
  nodeId: string,
  error: string,
): ProgressSnapshot {
  const next = patch(nodes, nodeId, {
    status: 'failed',
    error,
    endedAt: new Date().toISOString(),
  })
  // Everything not yet started will never start now.
  const idx = next.findIndex((n) => n.id === nodeId)
  for (let i = idx + 1; i < next.length && idx >= 0; i += 1) {
    if (next[i]!.status === 'pending') next[i] = { ...next[i]!, status: 'skipped' }
  }
  return snapshot(next)
}
