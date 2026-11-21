/**
 * What the focus rail's head says about the run.
 *
 * Same vocabulary as the standard status bar (`完成 / 出错 / 已中断`, the live
 * phase word), but reduced to one line that fits the narrow rail: the stage on
 * the right already carries the step-by-step trail, so repeating it here would
 * only crowd the conversation.
 */
import { isBodyPhase, stepFromPhase } from '../lib/run-steps'
import type { LastRunSummary, RunOutcome } from '../types'

export type FocusRunState = 'running' | 'idle' | RunOutcome

export type FocusRunStatus = {
  state: FocusRunState
  label: string
  /** Wall-clock of a finished run; null while live (the head clocks it). */
  elapsedMs: number | null
}

const OUTCOME_LABEL: Record<RunOutcome, string> = {
  done: '已完成',
  error: '出错',
  interrupted: '已中断',
}

export function focusRunStatus(
  running: boolean,
  phase: string | null,
  lastRun: LastRunSummary | null,
): FocusRunStatus {
  if (running) {
    const step = stepFromPhase(phase ?? '')
    return {
      state: 'running',
      // A missing phase is the run's opening beat, not a body phase.
      label: step ?? (phase && isBodyPhase(phase) ? '回复中' : '运行中'),
      elapsedMs: null,
    }
  }
  if (lastRun) {
    return {
      state: lastRun.outcome,
      label: OUTCOME_LABEL[lastRun.outcome],
      elapsedMs: lastRun.elapsedMs,
    }
  }
  return { state: 'idle', label: '空闲', elapsedMs: null }
}
