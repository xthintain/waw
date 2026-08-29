import { create } from 'zustand'
import type { WorkflowRunStatus } from '@waw/shared-types'

/** WS 推送的 workflow run 状态（无 nodes/progress，仅供收尾/去轮询用） */
export interface WorkflowRunUpdate {
  runId: string
  status: WorkflowRunStatus
  /** 到达时间（ms），用于节流合并 */
  ts: number
}

interface WorkflowRunState {
  activeBySession: Record<string, string>
  /** 最近一次收到推送的终态 runId（用于去除重复 onTerminal） */
  lastTerminalRunId: string | null
  setActiveRunId: (sessionId: string, runId: string) => void
  clearSession: (sessionId: string) => void
  /** WS workflow_run_updated 处理：标记该 run 是否已终态，供轮询方立即收尾 */
  applyRunUpdate: (runId: string, status: WorkflowRunStatus) => void
}

const TERMINAL: ReadonlySet<WorkflowRunStatus> = new Set(['completed', 'failed', 'cancelled'])

export const useWorkflowRunStore = create<WorkflowRunState>((set) => ({
  activeBySession: {},
  lastTerminalRunId: null,
  setActiveRunId: (sessionId, runId) =>
    set((s) => ({
      activeBySession: { ...s.activeBySession, [sessionId]: runId },
    })),
  clearSession: (sessionId) =>
    set((s) => {
      const { [sessionId]: _removed, ...activeBySession } = s.activeBySession
      return { activeBySession }
    }),
  applyRunUpdate: (runId, status) =>
    set((s) => ({
      lastTerminalRunId: TERMINAL.has(status) ? runId : s.lastTerminalRunId,
    })),
}))

export function isTerminalWorkflowRunStatus(status: WorkflowRunStatus): boolean {
  return TERMINAL.has(status)
}
