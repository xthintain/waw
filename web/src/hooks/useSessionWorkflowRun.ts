import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkflowRunSummary } from '@waw/shared-types'
import { workflowsApi } from '../services/api'
import { useWorkflowRunStore } from '../stores/workflow-run.store'
import type { AssistantWorkflowResultBlock } from '../lib/workflow-result-block'

const POLL_INTERVAL_MS = 800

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
  const clearSession = useWorkflowRunStore((s) => s.clearSession)
  const [run, setRun] = useState<WorkflowRunSummary | null>(null)
  const [expanded, setExpanded] = useState(false)
  const reportedTerminalRef = useRef<string | null>(null)
  const onTerminalRef = useRef(onTerminal)
  onTerminalRef.current = onTerminal

  useEffect(() => {
    setRun(null)
    reportedTerminalRef.current = null
    if (!sessionId || !activeRunId) return

    let cancelled = false
    let timer: number | null = null

    const refresh = async () => {
      try {
        const next = await workflowsApi.getRun(activeRunId)
        if (cancelled) return
        setRun(next)
        if (TERMINAL.has(next.status)) {
          if (timer !== null) {
            window.clearInterval(timer)
            timer = null
          }
          if (reportedTerminalRef.current !== next.id) {
            reportedTerminalRef.current = next.id
            onTerminalRef.current?.(next)
          }
        }
      } catch {
        // Keep the last successful snapshot so the rail does not flicker on transient failures.
      }
    }

    void refresh()
    timer = window.setInterval(() => void refresh(), POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      if (timer !== null) window.clearInterval(timer)
    }
  }, [activeRunId, sessionId])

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
