import type { LastRunSummary, SessionRunState } from '../types'

export type SessionRowRunStatus =
  | { kind: 'running'; label: 'Running'; startedAt: number | null }
  | { kind: 'complete'; label: 'Complete'; elapsedMs: number | null }

/**
 * Sidebar session-card status line: intentionally decoupled from the composer
 * status bar's live phase/thinking description. Shows only `Running` while a
 * turn is in flight, `Complete` right after a turn finishes cleanly, or `null`
 * (caller renders the conversation's last-updated timestamp).
 */
export function sessionRowStatus(
  live: SessionRunState | null,
  lastRun: LastRunSummary | null,
): SessionRowRunStatus | null {
  if (live) {
    return { kind: 'running', label: 'Running', startedAt: live.startedAt }
  }
  if (lastRun?.outcome === 'done') {
    return { kind: 'complete', label: 'Complete', elapsedMs: lastRun.elapsedMs }
  }
  return null
}
