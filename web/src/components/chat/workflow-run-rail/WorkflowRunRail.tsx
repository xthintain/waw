import type { WorkflowRunSummary } from '@waw/shared-types'
import { useSessionWorkflowRun } from '../../../hooks/useSessionWorkflowRun'
import { WorkflowNodeStepper } from './WorkflowNodeStepper'
import { WorkflowRunSummaryBar } from './WorkflowRunSummaryBar'

type WorkflowRunRailProps = {
  sessionId: string | null
  onRunTerminal?: (run: WorkflowRunSummary) => void
}

export function WorkflowRunRail({ sessionId, onRunTerminal }: WorkflowRunRailProps) {
  const { run, expanded, setExpanded, cancel, dismiss, visible } = useSessionWorkflowRun(
    sessionId,
    onRunTerminal,
  )

  if (!visible) return null

  return (
    <div className="shrink-0 overflow-hidden rounded-t-xl border border-b-0 border-[var(--color-line)] bg-white shadow-[0_-4px_16px_rgb(18_22_28/0.04)]">
      <WorkflowRunSummaryBar
        run={run}
        expanded={expanded}
        onToggle={() => setExpanded(!expanded)}
        onCancel={() => void cancel()}
        onDismiss={dismiss}
      />
      {expanded ? (
        <WorkflowNodeStepper nodes={run?.nodes} currentNodeId={run?.currentNodeId} />
      ) : null}
    </div>
  )
}
