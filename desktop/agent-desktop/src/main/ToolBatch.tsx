import { Fragment, useState, useSyncExternalStore } from 'react'
import {
  getWorkflowRunCardsVersion,
  subscribeWorkflowRunCards,
  workflowRunById,
} from '../agent/workflow-run-cards'
import { batchSummary } from '../lib/tool-batch-summary'
import { batchHookBadge } from '../lib/tool-hooks'
import { WORKFLOW_STATUS_LABEL, workflowProgress, workflowTone } from '../lib/workflow-format'
import { useDesktop } from '../store'
import type { ToolCard } from '../types'
import { UiSlot } from '../plugin/UiSlot'
import { CollapseTail } from './CollapseTail'
import { SubagentCard } from './SubagentCard'
import { ToolRow } from './ToolRow'
import {
  isWorkflowRunTool,
  runSummaryFromResult,
  WorkflowRunCard,
  workflowRunIdFromResult,
} from './WorkflowRunCard'

/**
 * 连续工具进同一折叠栏，直到中间出现正文或其他打断。
 * 不再每 5 个硬拆——否则第 6–10 会看起来像「又折进上一栏」或栏粘连。
 * 有正文穿插时由上层按时间线分段后再各调一次本组件。
 */
export function ToolBatchList({ tools }: { tools: ToolCard[] }) {
  if (tools.length === 0) return null
  return (
    <UiSlot id="tool.batch">
      <div className="tools">
        <ToolBatch tools={tools} />
      </div>
    </UiSlot>
  )
}

const NO_WORKFLOW_VERSION = 0
const noWorkflowSubscribe = () => () => {}
const noWorkflowVersion = () => NO_WORKFLOW_VERSION

/** The first workflow run in a batch, for the closed bar's progress chip. */
function useBatchWorkflow(tools: ToolCard[]) {
  // Only a batch that holds a run reads this store: a workflow frame arrives
  // once per node, and every other batch in the transcript has nothing to
  // learn from it.
  const hasWorkflow = tools.some((tool) => isWorkflowRunTool(tool.name))
  useSyncExternalStore(
    hasWorkflow ? subscribeWorkflowRunCards : noWorkflowSubscribe,
    hasWorkflow ? getWorkflowRunCardsVersion : noWorkflowVersion,
    hasWorkflow ? getWorkflowRunCardsVersion : noWorkflowVersion,
  )
  if (!hasWorkflow) return undefined
  for (const tool of tools) {
    if (!isWorkflowRunTool(tool.name)) continue
    // Same rule as the card: a host restart forgets the run, the submitted
    // summary still says how far it got — the closed bar must not go silent.
    const run =
      workflowRunById(workflowRunIdFromResult(tool.result)) ??
      runSummaryFromResult(tool.result) ??
      undefined
    if (run) return run
  }
  return undefined
}

function ToolBatch({ tools }: { tools: ToolCard[] }) {
  const { session } = useDesktop()
  const running = tools.some((tool) => tool.status === 'running')
  const failed = tools.some((tool) => tool.status === 'error')
  const workflow = useBatchWorkflow(tools)
  // A fan-out or a workflow run is the point of the turn, not a detail behind
  // "ran N tools": open the batch so the card (and its progress) is visible
  // without a click. Everything else still starts collapsed.
  const [open, setOpen] = useState(
    () =>
      tools.some((tool) => tool.name === 'cmd::subagent') ||
      tools.some((tool) => isWorkflowRunTool(tool.name)),
  )

  // The closed bar names the calls themselves — raw tool name plus the model's
  // description — instead of counting verbs. Two fit on the line; the rest are
  // behind the count.
  const { shown, extra } = batchSummary(tools)
  // Guard reports are drawn inside the card; the closed bar has to say that
  // one of them found a problem, or the user never opens it to look.
  const hookBadge = batchHookBadge(tools)
  const wfProgress = workflow ? workflowProgress(workflow) : null

  return (
    <div className={`tool-batch${running ? ' is-run' : ''}${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="tool-batch-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-chevron" data-open={open ? '1' : '0'} aria-hidden>
          ▾
        </span>
        <span className="tool-batch-acts">
          {shown.map((act, index) => (
            <Fragment key={act.id}>
              {index > 0 ? (
                <span className="tool-batch-sep" aria-hidden>
                  ·
                </span>
              ) : null}
              <span className="tool-batch-act">
                <code className="tool-batch-name">{act.name}</code>
                {act.description ? (
                  <span className="tool-batch-desc">{act.description}</span>
                ) : null}
              </span>
            </Fragment>
          ))}
          {extra > 0 ? (
            <span className="tool-batch-more" title={`还有 ${extra} 个调用`}>
              +{extra}
            </span>
          ) : null}
        </span>
        <span className="tool-batch-meta">
          {workflow && wfProgress ? (
            // A closed batch must still answer "how far along is it".
            <span className="tool-batch-wf" data-tone={workflowTone(workflow.status)}>
              {WORKFLOW_STATUS_LABEL[workflow.status]}
              {wfProgress.total > 0 ? ` ${wfProgress.done}/${wfProgress.total}` : ''}
            </span>
          ) : null}
          {hookBadge ? (
            <span
              className={`tool-batch-hook ${hookBadge.tone}`}
              title={hookBadge.title}
              data-tone={hookBadge.tone}
            >
              {hookBadge.label}
            </span>
          ) : null}
          {running ? (
            <span className="tool-badge run">
              <i className="tool-spin" aria-hidden />
              Running
            </span>
          ) : failed ? (
            <span className="tool-badge err">Error</span>
          ) : (
            <span className="tool-badge ok">Done</span>
          )}
        </span>
      </button>
      {open ? (
        <div className="tool-batch-body">
          {tools.map((tool) =>
            // A subagent fan-out gets its own card: the generic row can only
            // dump the JSON answer, and that is the one thing the reader needs
            // broken into children. A workflow run gets the same treatment:
            // the run outlives the call and its progress lives elsewhere.
            tool.name === 'cmd::subagent' ? (
              <SubagentCard key={tool.id} tool={tool} />
            ) : isWorkflowRunTool(tool.name) && workflowRunIdFromResult(tool.result) ? (
              <WorkflowRunCard key={tool.id} tool={tool} sessionId={session.id} />
            ) : (
              <ToolRow key={tool.id} tool={tool} />
            ),
          )}
        </div>
      ) : null}
      {open ? <CollapseTail onClick={() => setOpen(false)} /> : null}
    </div>
  )
}
