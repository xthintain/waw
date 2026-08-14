import type { WorkflowNodeProgress, WorkflowRunStatus } from '@waw/shared-types'

/** 工作流 Run 完成后插入聊天的结果块（仅前端 UI，默认折叠） */
export type AssistantWorkflowResultBlock = {
  kind: 'workflow_result'
  runId: string
  status: WorkflowRunStatus
  outputs?: Record<string, unknown>
  error?: string
  progress?: { done: number; total: number }
  nodes?: WorkflowNodeProgress[]
  endedAt?: string
  sandboxMode?: string
}
