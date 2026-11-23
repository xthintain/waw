/**
 * Translate a workflow run back into the design tree's execution snapshot.
 *
 * The workflow is authoritative while it runs; the tree only stores a snapshot
 * for the pane and for the model. Mapping is one-way and idempotent, so a late
 * progress frame cannot resurrect an older state.
 */
import type {
  DesignExecution,
  DesignExecutionEntry,
  DesignExecutionNodeState,
  TuiAgentDagUnitResult,
} from '@waw/shared-types'
import { readAgentDagResult, type DesignRunSummary, type DesignRunSubProgress } from './ports.js'

const NOTE_MAX = 600

function clip(text: string | undefined, max = NOTE_MAX): string | undefined {
  if (!text) return undefined
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

function mapSubState(
  status: DesignRunSubProgress['status'],
  cancelled: boolean,
): DesignExecutionNodeState {
  switch (status) {
    case 'running':
      return cancelled ? 'waiting' : 'running'
    case 'completed':
      return 'implemented'
    case 'failed':
      return 'failed'
    case 'skipped':
      // A cancelled run settles its in-flight rows to `skipped` so the task
      // panel has nothing spinning. For the tree those units did not fail and
      // were not dependency-blocked — the user stopped the run — so they go back
      // to `waiting` and `statusForEntry` turns them into `pending`.
      return cancelled ? 'waiting' : 'blocked'
    default:
      return 'waiting'
  }
}

function verdictsById(
  units: readonly TuiAgentDagUnitResult[] | undefined,
): Map<string, TuiAgentDagUnitResult> {
  return new Map((units ?? []).map((unit) => [unit.id, unit]))
}

function mapEntry(
  entry: DesignExecutionEntry,
  row: DesignRunSubProgress | undefined,
  verdict: TuiAgentDagUnitResult | undefined,
  cancelled: boolean,
): DesignExecutionEntry {
  if (verdict) {
    const note =
      clip(verdict.error) ??
      clip(
        typeof verdict.verdict === 'object' && verdict.verdict && 'summary' in verdict.verdict
          ? String((verdict.verdict as { summary?: unknown }).summary ?? '')
          : undefined,
      )
    return {
      ...entry,
      state:
        verdict.status === 'implemented'
          ? 'implemented'
          : verdict.status === 'blocked'
            ? 'blocked'
            : 'failed',
      attempts: verdict.attempts,
      ...(note ? { note } : {}),
    }
  }
  if (!row) return entry
  return {
    ...entry,
    state: mapSubState(row.status, cancelled),
    ...(typeof row.attempts === 'number' ? { attempts: row.attempts } : {}),
    ...(row.startedAt ? { startedAt: row.startedAt } : {}),
    ...(row.endedAt ? { endedAt: row.endedAt } : {}),
    ...(row.error ? { note: clip(row.error) } : {}),
  }
}

function phaseFor(
  run: DesignRunSummary,
  integration: DesignRunSubProgress | undefined,
): DesignExecution['phase'] {
  if (run.status !== 'running' && run.status !== 'queued') return undefined
  if (!integration || integration.status === 'pending') return 'implementing'
  if (integration.status === 'running') return 'integrating'
  return 'testing'
}

function testFor(run: DesignRunSummary): DesignExecution['test'] {
  const result = readAgentDagResult(run.outputs)
  const integration = result?.integration
  if (!integration || integration.status === 'skipped') return undefined
  const verdict =
    integration.verdict && typeof integration.verdict === 'object'
      ? (integration.verdict as Record<string, unknown>)
      : {}
  const command = typeof verdict.command === 'string' ? verdict.command : undefined
  const summary =
    typeof verdict.summary === 'string'
      ? verdict.summary
      : typeof verdict.reason === 'string'
        ? verdict.reason
        : undefined
  const rounds =
    typeof verdict.rounds === 'number' && Number.isFinite(verdict.rounds)
      ? Math.max(1, Math.trunc(verdict.rounds))
      : undefined
  return {
    status: integration.status === 'completed' ? 'passed' : 'failed',
    ...(command ? { command } : {}),
    ...(summary ? { summary: clip(summary, 800) } : {}),
    ...(rounds ? { rounds } : {}),
  }
}

export function applyRunToExecution(base: DesignExecution, run: DesignRunSummary): DesignExecution {
  const rows = new Map(
    (run.subProgress ?? []).filter((row) => row.role !== 'integration').map((row) => [row.id, row]),
  )
  const integration = (run.subProgress ?? []).find((row) => row.role === 'integration')
  const result = readAgentDagResult(run.outputs)
  const verdicts = verdictsById(result?.units)
  const cancelled = run.status === 'cancelled'
  const entries = base.entries.map((entry) =>
    mapEntry(entry, rows.get(entry.nodeId), verdicts.get(entry.nodeId), cancelled),
  )
  const status: DesignExecution['status'] =
    run.status === 'completed'
      ? 'passed'
      : run.status === 'failed'
        ? 'failed'
        : run.status === 'cancelled'
          ? 'cancelled'
          : 'running'
  const failedVerdict = result?.units?.find(
    (unit) => unit.status === 'failed' || unit.status === 'blocked',
  )
  const error =
    status === 'failed'
      ? (clip(run.error) ?? clip(failedVerdict?.error) ?? clip(result?.error) ?? '并行实现未通过')
      : undefined
  const test = testFor(run)
  return {
    ...base,
    workflowRunId: run.id,
    status,
    ...(phaseFor(run, integration) ? { phase: phaseFor(run, integration) } : { phase: undefined }),
    entries,
    ...(test ? { test } : {}),
    ...(error ? { error } : {}),
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
  }
}
