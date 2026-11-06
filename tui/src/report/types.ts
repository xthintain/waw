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

export type ReportStatus = 'running' | 'done' | 'failed' | 'partial' | 'cancelled'

export type ReportStepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

export interface ReportStep {
  /** Stable within the report; a later `step` with the same key updates it. */
  key: string
  label: string
  state: ReportStepState
  /** One line under the label — the "12,480 / 31,000 rows" kind of detail. */
  detail?: string
}

export interface ReportFact {
  label: string
  value: string
  tone?: 'ok' | 'warn' | 'bad'
}

export interface ReportArtifact {
  label: string
  /** A workspace-relative path, a URL, or both. */
  path?: string
  url?: string
  note?: string
}

export interface Report {
  id: string
  sessionId: string
  title: string
  status: ReportStatus
  /** The one-line "what is happening right now". */
  note?: string
  steps?: ReportStep[]
  /** Free-form markdown for a result block (and a closing note for a run). */
  summary?: string
  facts?: ReportFact[]
  artifacts?: ReportArtifact[]
  createdAt: number
  updatedAt: number
}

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
