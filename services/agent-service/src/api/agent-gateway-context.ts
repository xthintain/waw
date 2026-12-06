import type { Server, WebSocket } from 'ws'
import type {
  AgentStreamEvent,
  AttachmentRef,
  LlmReasoningEffort,
  SessionRuntimeMeta,
} from '@waw/shared-types'
import type { RunLoopHost } from '../business/agent-gateway/ports'
import type { SessionGoalService } from '../business/goals/session-goal.service'
import type { LlmStreamOptions } from '../business/llm-provider'
import type { enrichInputForLlm } from '../business/ocr/enrich-input-for-llm'
import type { SessionPlanService } from '../business/plans/session-plan.service'
import type { SessionRecord } from '../business/session-store'

/** Narrow host contract passed to `agent-gateway-*.ts` handlers (breaks helper -> gateway cycles). */
export interface AgentGatewayHost extends RunLoopHost {
  server: Server
  readonly compressionTasks: Map<
    string,
    {
      promise: Promise<{ summary: string; compressed: boolean } | null>
      startedAt: number
      described: number
    }
  >
  goals(): SessionGoalService
  plans(): SessionPlanService
  enrichForSession(
    sessionId: string,
    input: string,
    attachments: AttachmentRef[] | undefined,
    accessToken: string | undefined,
  ): ReturnType<typeof enrichInputForLlm>
  resolveLlmOptionsForRun(
    userId: string,
    sessionId: string,
    overrides?: {
      hubModelId?: string
      reasoningEffort?: LlmReasoningEffort
      persistMeta?: boolean
    },
  ): Promise<{
    llmOptions: LlmStreamOptions
    contextStats?: {
      usedTokens: number
      limitTokens: number
      thresholdTokens: number
      compressed: boolean
    }
  }>
  buildSessionMeta(
    session: SessionRecord | undefined,
    sessionId: string,
    userId: string,
  ): Promise<SessionRuntimeMeta | undefined>
  send(client: WebSocket, event: AgentStreamEvent): void
}
