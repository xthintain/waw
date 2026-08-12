import { useSessionWorkflowRun } from '../../../hooks/useSessionWorkflowRun'
import { WorkflowNodeStepper } from './WorkflowNodeStepper'
import { WorkflowRunSummaryBar } from './WorkflowRunSummaryBar'

type WorkflowRunRailProps = {
  sessionId: string | null
}

export function WorkflowRunRail({ sessionId }: WorkflowRunRailProps) {
  const { run, expanded, setExpanded, cancel, dismiss, visible } = useSessionWorkflowRun(sessionId)

  if (!visible) return null

  return (
    <div className="shrink-0">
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
