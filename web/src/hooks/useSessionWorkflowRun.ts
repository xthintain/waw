import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkflowRunSummary } from '@waw/shared-types'
import { workflowsApi } from '../services/api'
import { useWorkflowRunStore } from '../stores/workflow-run.store'
import type { AssistantWorkflowResultBlock } from '../lib/workflow-result-block'

const TERMINAL: ReadonlySet<WorkflowRunSummary['status']> = new Set([
  'completed',
  'failed',
  'cancelled',
])

type UseSessionWorkflowRunResult = {
  run: WorkflowRunSummary | null
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  cancel: () => Promise<void>
  dismiss: () => void
  visible: boolean
}

export function useSessionWorkflowRun(
  sessionId: string | null,
  onTerminal?: (run: WorkflowRunSummary) => void,
): UseSessionWorkflowRunResult {
  const activeRunId = useWorkflowRunStore((s) =>
    sessionId ? s.activeBySession[sessionId] : undefined,
  )
  const lastTerminalRunId = useWorkflowRunStore((s) => s.lastTerminalRunId)
  const clearSession = useWorkflowRunStore((s) => s.clearSession)
  const [run, setRun] = useState<WorkflowRunSummary | null>(null)
  const [expanded, setExpanded] = useState(false)
  const reportedTerminalRef = useRef<string | null>(null)
  const onTerminalRef = useRef(onTerminal)
  onTerminalRef.current = onTerminal
  const fetchInFlightRef = useRef(false)

  // 终态一次性拉取完整 run（仅一次，不轮询）：把 WS 推送的轻量状态补全为完整 summary
  const fetchFinal = useCallback(async (runId: string) => {
    if (fetchInFlightRef.current) return
    fetchInFlightRef.current = true
    try {
      const next = await workflowsApi.getRun(runId)
      setRun(next)
      if (TERMINAL.has(next.status) && reportedTerminalRef.current !== next.id) {
        reportedTerminalRef.current = next.id
        onTerminalRef.current?.(next)
      }
    } catch {
      // 保留上一次快照，避免 rail 闪烁
    } finally {
      fetchInFlightRef.current = false
    }
  }, [])

  // 初始：拉一次当前快照（若无 WS 推送兜底也能显示）
  useEffect(() => {
    setRun(null)
    reportedTerminalRef.current = null
    if (!sessionId || !activeRunId) return
    let cancelled = false
    void workflowsApi
      .getRun(activeRunId)
      .then((next) => {
        if (cancelled) return
        setRun(next)
        if (TERMINAL.has(next.status)) {
          reportedTerminalRef.current = next.id
          onTerminalRef.current?.(next)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [activeRunId, sessionId])

  // WS 推送驱动：收到终态即一次性补全，避免 800ms 轮询
  useEffect(() => {
    if (!activeRunId || !lastTerminalRunId) return
    if (lastTerminalRunId === activeRunId) {
      void fetchFinal(activeRunId)
    }
  }, [activeRunId, lastTerminalRunId, fetchFinal])

  const dismiss = useCallback(() => {
    if (!sessionId) return
    clearSession(sessionId)
    setRun(null)
  }, [clearSession, sessionId])

  const cancel = useCallback(async () => {
    if (!activeRunId) return
    const next = await workflowsApi.cancelRun(activeRunId)
    setRun(next)
    if (TERMINAL.has(next.status) && reportedTerminalRef.current !== next.id) {
      reportedTerminalRef.current = next.id
      onTerminalRef.current?.(next)
    }
  }, [activeRunId])

  return {
    run,
    expanded,
    setExpanded,
    cancel,
    dismiss,
    visible: Boolean(activeRunId),
  }
}

export function workflowResultBlockFromRun(run: WorkflowRunSummary): AssistantWorkflowResultBlock {
  return {
    kind: 'workflow_result',
    runId: run.id,
    status: run.status,
    outputs: run.outputs,
    error: run.error,
    progress: run.progress,
    nodes: run.nodes,
    endedAt: run.endedAt,
    sandboxMode: run.sandboxMode,
  }
}
