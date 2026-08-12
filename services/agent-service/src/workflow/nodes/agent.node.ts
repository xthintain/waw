import type { AgentStreamEvent } from '@waw/shared-types'
import type { NodeExecutor } from './exec-types'

/** Agent 节点：复用 AgentRunner，对话写入绑定 session 的 ConversationMemory（PG） */
export const executeAgentNode: NodeExecutor = async (inputs, ctx) => {
  const prompt = inputs.prompt == null ? '' : String(inputs.prompt)
  if (!prompt.trim()) throw new Error('Agent node: prompt required')

  const history = ctx.memory.getLlmMessages(ctx.sessionId, ctx.userId)
  const openAiTools = ctx.tools.toOpenAiTools()

  ctx.memory.appendUiMessage(ctx.sessionId, ctx.userId, {
    role: 'user',
    text: `[workflow:${ctx.runId}] ${prompt}`,
  })

  let assistantText = ''
  let lastMessages: import('../../business/llm-provider').LlmMessage[] = []

  const llmOptions =
    typeof inputs.model_id === 'string' && inputs.model_id.trim()
      ? { hubModelId: inputs.model_id.trim() }
      : undefined

  for await (const ev of ctx.agentRunner.run({
    input: prompt,
    history,
    requestId: ctx.runId,
    sessionId: ctx.sessionId,
    userId: ctx.userId,
    signal: ctx.signal,
    tools: openAiTools,
    sandboxRoot: ctx.sandboxRoot,
    cgroupPath: ctx.cgroupPath,
    systemdSlice: ctx.systemdSlice,
    onMessagesUpdate: (msgs) => {
      lastMessages = msgs
      ctx.memory.setLlmMessages(ctx.sessionId, ctx.userId, msgs)
    },
    llmOptions,
  })) {
    if (ev.type === 'token') {
      assistantText += (ev as Extract<AgentStreamEvent, { type: 'token' }>).text
    } else if (ev.type === 'error') {
      throw new Error((ev as Extract<AgentStreamEvent, { type: 'error' }>).message)
    }
  }

  if (lastMessages.length) {
    ctx.memory.setLlmMessages(ctx.sessionId, ctx.userId, lastMessages)
  }

  const finalText =
    assistantText ||
    (() => {
      const last = [...lastMessages].reverse().find((m) => m.role === 'assistant')
      return typeof last?.content === 'string' ? last.content : ''
    })()

  ctx.memory.appendUiMessage(ctx.sessionId, ctx.userId, {
    role: 'assistant',
    text: finalText || '(empty)',
  })

  return [finalText, finalText]
}
