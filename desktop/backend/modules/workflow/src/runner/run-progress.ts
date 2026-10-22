import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WorkflowNodeProgress, WorkflowPrompt } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('run-progress', 'workflow', 'basic')

export interface ProgressSnapshot {
  nodes: WorkflowNodeProgress[]
  currentNodeId?: string
  progress: { done: number; total: number }
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'skipped'])

function cloneNodes(nodes: WorkflowNodeProgress[]): WorkflowNodeProgress[] {
  return nodes.map((n) => ({ ...n }))
}

function computeProgress(nodes: WorkflowNodeProgress[]): { done: number; total: number } {
  const done = nodes.filter((n) => TERMINAL_STATUSES.has(n.status)).length
  return { done, total: nodes.length }
}

export function createInitialProgress(
  order: string[],
  prompt: WorkflowPrompt,
): WorkflowNodeProgress[] {
  log.debug({ nodeCount: order.length }, 'initial progress created')
  return order.map((id) => ({
    id,
    classType: prompt[id]?.class_type ?? '',
    status: 'pending' as const,
  }))
}

export function snapshotFromNodes(
  nodes: WorkflowNodeProgress[],
  currentNodeId?: string,
): ProgressSnapshot {
  return {
    nodes,
    ...(currentNodeId !== undefined ? { currentNodeId } : {}),
    progress: computeProgress(nodes),
  }
}

export function markNodeRunning(nodes: WorkflowNodeProgress[], nodeId: string): ProgressSnapshot {
  const next = cloneNodes(nodes)
  const idx = next.findIndex((n) => n.id === nodeId)
  if (idx >= 0) {
    next[idx] = {
      ...next[idx]!,
      status: 'running',
      startedAt: new Date().toISOString(),
    }
  }
  log.debug({ nodeId }, 'node marked running')
  return snapshotFromNodes(next, nodeId)
}

export function markNodeCompleted(nodes: WorkflowNodeProgress[], nodeId: string): ProgressSnapshot {
  const next = cloneNodes(nodes)
  const idx = next.findIndex((n) => n.id === nodeId)
  if (idx >= 0) {
    next[idx] = {
      ...next[idx]!,
      status: 'completed',
      endedAt: new Date().toISOString(),
    }
  }
  log.debug({ nodeId }, 'node marked completed')
  return snapshotFromNodes(next)
}

export function markNodeFailed(
  nodes: WorkflowNodeProgress[],
  nodeId: string,
  error: string,
): ProgressSnapshot {
  const next = cloneNodes(nodes)
  const idx = next.findIndex((n) => n.id === nodeId)
  if (idx >= 0) {
    next[idx] = {
      ...next[idx]!,
      status: 'failed',
      error,
      endedAt: new Date().toISOString(),
    }
    for (let i = idx + 1; i < next.length; i++) {
      next[i] = { ...next[i]!, status: 'skipped' }
    }
  }
  log.debug({ nodeId, err: error }, 'node marked failed')
  return snapshotFromNodes(next)
}

export function writeProgressFile(runDir: string, snapshot: ProgressSnapshot): void {
  const filePath = join(runDir, 'progress.json')
  writeFileSync(filePath, JSON.stringify(snapshot, null, 2), 'utf8')
}

export function readProgressFile(runDir: string): ProgressSnapshot | null {
  const filePath = join(runDir, 'progress.json')
  if (!existsSync(filePath)) {
    return null
  }
  const raw = readFileSync(filePath, 'utf8')
  return JSON.parse(raw) as ProgressSnapshot
}
