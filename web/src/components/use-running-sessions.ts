import { useLiveRunsStore } from '../stores/live-runs.store'

export function useRunningSessions() {
  useLiveRunsStore((s) => s.nonce)
  return useLiveRunsStore.getState
}
