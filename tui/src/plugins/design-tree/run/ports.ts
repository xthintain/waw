/**
 * The workflow run registry, as design-tree needs it.
 *
 * Structural on purpose: the design plugin must not import workflow source. The
 * shapes below are the subset of `WorkflowRuns` the adapter reads, so the
 * workflow module can change its internals without dragging design-tree along.
 */
import type { TuiAgentDagResult } from '@waw/shared-types'

export type DesignRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface DesignRunSubProgress {
  id: string
  label?: string
  role?: 'unit' | 'integration' | 'dynamic'
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
  attempts?: number
  startedAt?: string
  endedAt?: string
  error?: string
}

export interface DesignRunSummary {
  id: string
  status: DesignRunStatus
  createdAt: string
  endedAt?: string
  error?: string
  outputs?: Record<string, unknown>
  currentNodeId?: string
  progress?: { done: number; total: number }
  progressBasis?: 'graph' | 'subnodes'
  subProgress?: DesignRunSubProgress[]
}

export interface DesignRunStartInput {
  sessionId: string
  label: string
  fills: Record<string, unknown>
  resources?: { timeoutSec?: number; notify?: 'none' | 'wake' }
}

/** The one template the design service is allowed to trigger. */
export const DESIGN_RUN_TEMPLATE_ID = 'design-parallel'

export interface DesignRunPort {
  startFromTemplate(templateId: string, input: DesignRunStartInput): Promise<DesignRunSummary>
  watch(runId: string, listener: (run: DesignRunSummary) => void): () => void
  wait(runId: string): Promise<DesignRunSummary>
  cancel(runId: string): boolean
}

/** Narrow the workflow run's outputs to the AgentDag result without `any`. */
export function readAgentDagResult(
  outputs: Record<string, unknown> | undefined,
): TuiAgentDagResult | null {
  const result = outputs?.result
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null
  const record = result as Record<string, unknown>
  if (typeof record.ok !== 'boolean') return null
  return record as unknown as TuiAgentDagResult
}
