// executeRun 流事件副作用：按 event.type 分发，避免 gateway 内长 if 链。
import type { AgentStreamEvent, SessionAssistantBlock } from '@desktop/shared-types'
import {
  appendUiThinking,
  appendUiToken,
  appendUiToolCall,
  finalizeUiBlocks,
  finishUiTool,
  retractUiBlocks,
  textFromUiBlocks,
} from '@desktop/session/ui-message-blocks'
import { estimateMessageTokens } from '@desktop/context/context-compressor'
import type { LlmMessage } from '@desktop/llm-hub/llm-provider'
import type { ConversationMemory, RunCheckpoint } from '@desktop/session/conversation-memory'
import type { SessionRunService } from '@desktop/session/session-run.service'

export interface RunStreamState {
  assistantUi: string
  uiBlocks: SessionAssistantBlock[]
  completed: boolean
}

export interface RunStreamDeps {
  requestId: string
  sessionId: string
  userId: string
  startedAt: number
  run: {
    messages: LlmMessage[]
    reason: 'user_interrupt' | 'disconnect' | 'client_abort' | 'regenerate'
    /** false 后不再把半截助手写回 memory（done / 中断已定稿） */
    liveDraft: boolean
  }
  contextCompressed?: boolean
  memory: ConversationMemory
  runs: SessionRunService
  persistInterruptedCheckpoint: () => void
  saveFailedCheckpoint: () => void
  /** goal 续跑中间轮：不落 UI / 不 finishRun / 不转发 done */
  deferDone?: boolean
}

export type RunStreamOutcome =
  { action: 'forward'; event: AgentStreamEvent; after?: 'run_timing' } | { action: 'skip_send' }

type EffectMap = {
  [K in AgentStreamEvent['type']]?: (
    event: Extract<AgentStreamEvent, { type: K }>,
    state: RunStreamState,
    deps: RunStreamDeps,
  ) => RunStreamOutcome
}

const effects: EffectMap = {
  token: (event, state) => {
    state.assistantUi += event.text
    state.uiBlocks = appendUiToken(state.uiBlocks, event.text)
    return { action: 'forward', event }
  },

  thinking: (event, state) => {
    state.uiBlocks = appendUiThinking(state.uiBlocks, event.text)
    return { action: 'forward', event }
  },

  retract: (event, state) => {
    const dropText = event.dropTextChars ?? 0
    if (dropText > 0) {
      state.assistantUi = state.assistantUi.slice(
        0,
        Math.max(0, state.assistantUi.length - dropText),
      )
    }
    state.uiBlocks = retractUiBlocks(state.uiBlocks, {
      ...(event.dropTextChars ? { text: event.dropTextChars } : {}),
      ...(event.dropThinkingChars ? { thinking: event.dropThinkingChars } : {}),
    })
    return { action: 'forward', event }
  },

  tool_call: (event, state) => {
    if (event.tool !== 'session') {
      state.uiBlocks = appendUiToolCall(state.uiBlocks, event.callId, event.tool, event.args)
    }
    return { action: 'forward', event }
  },

  tool_result: (event, state) => {
    state.uiBlocks = finishUiTool(state.uiBlocks, event.callId, event.result)
    return { action: 'forward', event }
  },

  done: (event, state, deps) => {
    if (deps.deferDone) {
      return { action: 'skip_send' }
    }
    state.completed = true
    deps.run.liveDraft = false
    deps.memory.removeInProgressAssistant(deps.sessionId, deps.userId, deps.requestId)
    const finalized = finalizeUiBlocks(state.uiBlocks)
    const textOnly = textFromUiBlocks(finalized).trim() || state.assistantUi.trim()
    if (textOnly || finalized.some((b) => b.kind === 'tool' || b.kind === 'thinking')) {
      deps.memory.appendUiMessage(deps.sessionId, deps.userId, {
        role: 'assistant',
        text: textOnly,
        blocks: finalized.length ? finalized : undefined,
      })
    }
    deps.memory.setLlmMessages(deps.sessionId, deps.userId, deps.run.messages)
    deps.memory.clearCheckpoint(deps.sessionId, deps.userId)
    deps.runs.finishRun({
      requestId: deps.requestId,
      durationMs: Date.now() - deps.startedAt,
      contextTokensUsed: estimateMessageTokens(deps.run.messages),
      compressed: deps.contextCompressed,
      // done 事件到达 = 正常收尾（灰）
      outcome: 'done',
    })
    return { action: 'forward', event, after: 'run_timing' }
  },

  interrupted: (event, state, deps) => {
    deps.run.liveDraft = false
    if (deps.run.reason === 'regenerate') {
      deps.memory.removeInProgressAssistant(deps.sessionId, deps.userId, deps.requestId)
      return { action: 'skip_send' }
    }
    const forwarded: AgentStreamEvent = { ...event, reason: deps.run.reason }
    deps.persistInterruptedCheckpoint()
    deps.memory.removeInProgressAssistant(deps.sessionId, deps.userId, deps.requestId)
    if ((state.assistantUi || state.uiBlocks.length) && deps.run.reason !== 'disconnect') {
      const finalized = finalizeUiBlocks(state.uiBlocks)
      const textOnly = textFromUiBlocks(finalized).trim() || state.assistantUi.trim()
      deps.memory.appendUiMessage(deps.sessionId, deps.userId, {
        role: 'assistant',
        text: `${textOnly}\n[已中断]`,
        blocks: finalized.length ? finalized : undefined,
      })
    }
    return { action: 'forward', event: forwarded }
  },

  error: (event, _state, deps) => {
    // 异常终止（上游 fetch terminated/failed）：必须与 done/interrupted 一样定稿，
    // 否则 liveDraft 仍为 true，finally 会把半截草稿原样写回，thinking 永久停留在 streaming。
    deps.run.liveDraft = false
    deps.saveFailedCheckpoint()
    deps.memory.removeInProgressAssistant(deps.sessionId, deps.userId, deps.requestId)
    const finalized = finalizeUiBlocks(_state.uiBlocks)
    const textOnly = textFromUiBlocks(finalized).trim() || _state.assistantUi.trim()
    if (textOnly || finalized.length) {
      deps.memory.appendUiMessage(deps.sessionId, deps.userId, {
        role: 'assistant',
        text: `${textOnly}\n\n**[错误]** ${event.message}`,
        blocks: finalized.length ? finalized : undefined,
      })
    }
    return { action: 'forward', event }
  },
}

export function applyRunStreamEvent(
  event: AgentStreamEvent,
  state: RunStreamState,
  deps: RunStreamDeps,
): RunStreamOutcome {
  const effect = effects[event.type] as
    ((e: AgentStreamEvent, s: RunStreamState, d: RunStreamDeps) => RunStreamOutcome) | undefined
  if (!effect) return { action: 'forward', event }
  return effect(event, state, deps)
}

export function failedCheckpointPayload(
  requestId: string,
  sessionId: string,
  userId: string,
  messages: LlmMessage[],
): RunCheckpoint {
  return {
    requestId,
    sessionId,
    userId,
    status: 'failed',
    messages,
    updatedAt: new Date().toISOString(),
  }
}
