import { create } from 'zustand'

interface WorkflowRunState {
  activeBySession: Record<string, string>
  setActiveRunId: (sessionId: string, runId: string) => void
  clearSession: (sessionId: string) => void
}

export const useWorkflowRunStore = create<WorkflowRunState>((set) => ({
  activeBySession: {},
  setActiveRunId: (sessionId, runId) =>
    set((s) => ({
      activeBySession: { ...s.activeBySession, [sessionId]: runId },
    })),
  clearSession: (sessionId) =>
    set((s) => {
      const { [sessionId]: _removed, ...activeBySession } = s.activeBySession
      return { activeBySession }
    }),
}))
