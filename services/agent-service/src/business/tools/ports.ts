// Ports the tool layer needs from the orchestrators above it.
//
// `business/` must not import `agents/` or `workflow/` classes; the composition
// root (app.module.ts) binds the real implementations to these tokens. Keep each
// port to the exact surface the tool handlers call — widening it re-couples the
// layers the gate is meant to keep apart.
import type {
  AgentStreamEvent,
  CreateWorkflowRunRequest,
  CreateWorkflowTemplateRequest,
  UpdateWorkflowTemplateRequest,
  WorkflowRunSummary,
  WorkflowTemplate,
} from '@waw/shared-types'
import type { LlmMessage, LlmStreamOptions } from '../llm-provider'
import type { OpenAiTool } from './surface/tool-registry'
import type { RunToolSurface } from './surface/run-tool-surface'

/** One isolated child run, as `cmd::subagent` asks for it. */
export interface SubagentRunParams {
  input: string
  history: LlmMessage[]
  requestId: string
  sessionId: string
  userId?: string
  signal: AbortSignal
  tools: () => OpenAiTool[]
  toolSurface: RunToolSurface
  sandboxRoot?: string
  cgroupPath?: string
  systemdSlice?: string
  maxRounds?: number
  onMessagesUpdate?: (messages: LlmMessage[]) => void
  llmOptions?: LlmStreamOptions
}

export interface SubagentRunnerPort {
  run(params: SubagentRunParams): AsyncIterable<AgentStreamEvent>
}

/** The workflow tool family only creates runs; queries stay on HTTP. */
export interface WorkflowRunnerPort {
  createRun(userId: string, body: CreateWorkflowRunRequest): Promise<WorkflowRunSummary>
}

export interface WorkflowTemplatePort {
  list(userId: string): Promise<WorkflowTemplate[]>
  get(userId: string, id: string): Promise<WorkflowTemplate | null>
  create(userId: string, body: CreateWorkflowTemplateRequest): Promise<WorkflowTemplate>
  update(
    userId: string,
    id: string,
    body: UpdateWorkflowTemplateRequest,
  ): Promise<WorkflowTemplate | null>
}
