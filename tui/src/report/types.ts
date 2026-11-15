/**
 * The report pane's state: one block per process / result the model wants to
 * keep visible.
 *
 * A report is not a task record and not a plan: the host's TaskRegistry knows
 * what it started, the plan knows what must be done, and a report is what the
 * model chose to SHOW about either — plus anything else it is watching. The
 * shape stays deliberately flat: steps, a summary, numbers and artifacts are
 * optional parts of one block, so "progress" and "result" are the same object
 * with different fields filled in.
 */
import type {
  TuiReport,
  TuiReportArtifact,
  TuiReportFact,
  TuiReportStatus,
  TuiReportStep,
  TuiReportStepState,
} from '@waw/shared-types'

// 形状唯一来源：`@waw/shared-types` 的 `tui-wire.ts`（与 desktop 壳逐字一致）。
export type ReportStatus = TuiReportStatus
export type ReportStepState = TuiReportStepState
export type ReportStep = TuiReportStep
export type ReportFact = TuiReportFact
export type ReportArtifact = TuiReportArtifact
export type Report = TuiReport

/**
 * Caps are part of the contract: a block is rendered in a 340px rail, and the
 * model pays for every character on the next turn. Over-long input is clipped
 * rather than refused — a formatting mistake must not cost a retry.
 */
export const REPORT_CAPS = {
  title: 60,
  note: 120,
  stepLabel: 60,
  stepDetail: 160,
  summary: 2000,
  factLabel: 40,
  factValue: 80,
  artifactLabel: 60,
  artifactNote: 120,
  steps: 20,
  facts: 8,
  artifacts: 8,
  /** Blocks per session. Past this, `open` refuses instead of dropping state. */
  reports: 12,
} as const

const STATUSES: readonly ReportStatus[] = ['running', 'done', 'failed', 'partial', 'cancelled']
const STEP_STATES: readonly ReportStepState[] = ['pending', 'running', 'done', 'failed', 'skipped']

export function isReportStatus(value: unknown): value is ReportStatus {
  return typeof value === 'string' && (STATUSES as readonly string[]).includes(value)
}

export function isStepState(value: unknown): value is ReportStepState {
  return typeof value === 'string' && (STEP_STATES as readonly string[]).includes(value)
}

export function clip(value: string, max: number): string {
  const trimmed = value.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

/** Terminal states stop the pane's elapsed timer and let a block settle. */
export function isTerminal(status: ReportStatus): boolean {
  return status !== 'running'
}

export function stepCounts(report: Pick<Report, 'steps'>): { done: number; total: number } {
  const steps = report.steps ?? []
  const done = steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
  return { done, total: steps.length }
}
