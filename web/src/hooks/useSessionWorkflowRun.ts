import { useCallback, useEffect, useState } from 'react'
import type { WorkflowRunSummary } from '@waw/shared-types'
import { workflowsApi } from '../services/api'
import { useWorkflowRunStore } from '../stores/workflow-run.store'

const POLL_INTERVAL_MS = 800
const COMPLETED_VISIBLE_MS = 4_000

type UseSessionWorkflowRunResult = {
  run: WorkflowRunSummary | null
  expanded: boolean
  setExpanded: (expanded: boolean) => void
  cancel: () => Promise<void>
  dismiss: () => void
  visible: boolean
}

export function useSessionWorkflowRun(sessionId: string | null): UseSessionWorkflowRunResult {
  const activeRunId = useWorkflowRunStore((s) =>
    sessionId ? s.activeBySession[sessionId] : undefined,
  )
  const clearSession = useWorkflowRunStore((s) => s.clearSession)
  const [run, setRun] = useState<WorkflowRunSummary | null>(null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    setRun(null)
    if (!sessionId || !activeRunId) return

    let cancelled = false
    const refresh = async () => {
      try {
        const next = await workflowsApi.getRun(activeRunId)
        if (!cancelled) setRun(next)
      } catch {
        // Keep the last successful snapshot so the rail does not flicker on transient failures.
      }
    }

    void refresh()
    const timer = window.setInterval(() => void refresh(), POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeRunId, sessionId])

  useEffect(() => {
    if (!sessionId || !activeRunId || run?.status !== 'completed') return
    const timer = window.setTimeout(() => {
      const current = useWorkflowRunStore.getState().activeBySession[sessionId]
      if (current === activeRunId) clearSession(sessionId)
    }, COMPLETED_VISIBLE_MS)
    return () => window.clearTimeout(timer)
  }, [activeRunId, clearSession, run?.status, sessionId])

  const dismiss = useCallback(() => {
    if (!sessionId) return
    clearSession(sessionId)
    setRun(null)
  }, [clearSession, sessionId])

  const cancel = useCallback(async () => {
    if (!activeRunId) return
    const next = await workflowsApi.cancelRun(activeRunId)
    setRun(next)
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
