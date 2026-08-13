import type { WorkflowNodeProgress, WorkflowNodeRunStatus } from '@waw/shared-types'

export type CanvasNodeRunTone = 'idle' | 'pending' | 'running' | 'completed' | 'failed' | 'skipped'

export function toneForNodeStatus(status: WorkflowNodeRunStatus | undefined): CanvasNodeRunTone {
  if (status === undefined) {
    return 'idle'
  }
  return status
}

/** 返回 nodeId → tone；无进度时全部 idle */
export function mapRunProgressTones(
  promptNodeIds: string[],
  nodes: WorkflowNodeProgress[] | undefined,
): Record<string, CanvasNodeRunTone> {
  const statusById = new Map<string, WorkflowNodeRunStatus>()
  if (nodes) {
    for (const node of nodes) {
      statusById.set(node.id, node.status)
    }
  }

  const tones: Record<string, CanvasNodeRunTone> = {}
  for (const id of promptNodeIds) {
    tones[id] = toneForNodeStatus(statusById.get(id))
  }
  return tones
}

export const RUN_TONE_COLORS: Record<CanvasNodeRunTone, { color: string; bgcolor: string }> = {
  idle: { color: '', bgcolor: '' },
  pending: { color: '#6b7280', bgcolor: '#374151' },
  running: { color: '#c45c26', bgcolor: '#5c3a1e' },
  completed: { color: '#5c7a3a', bgcolor: '#2f3d1f' },
  failed: { color: '#b42318', bgcolor: '#4a1510' },
  skipped: { color: '#6e5f52', bgcolor: '#3a322c' },
}
