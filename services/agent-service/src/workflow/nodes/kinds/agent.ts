import type { AgentStreamEvent } from '@waw/shared-types'
import { RunToolSurface } from '../../../business/tools/surface/run-tool-surface'
import { defineNode } from '../kind'

/**
 * Agent 节点：复用 AgentRunner，但**隔离于主会话对话**。
 * - 不向 UI memory 追加 user/assistant（否则 Chat 正文会被 [workflow:…] 污染）
 * - 不覆盖会话 LLM messages（节点内工具循环仅本地累计）
 * 进度请看 WorkflowRunRail；节点输出仍经图边传到下游。
 */
export const Agent = defineNode({
  def: {
    class_type: 'Agent',
    display_name: 'Agent',
    category: 'agent',
    description: '调用会话 Agent（LLM + 工具循环）；对话写入绑定 session。',
    search_aliases: ['llm', 'chat', 'assistant'],
    input_types: {
      required: { prompt: ['STRING', { multiline: true }] },
      optional: {
        system: ['STRING', { multiline: true }],
        model_id: ['STRING', { tooltip: 'Hub 模型条目 id，可选' }],
      },
    },
    return_types: ['AGENT_REPLY', 'STRING'],
    return_names: ['reply', 'text'],
    output_tooltips: ['Agent 回复（AGENT_REPLY）', '同内容字符串'],
  },
  execute: async (inputs, ctx) => {
    const prompt = inputs.prompt == null ? '' : String(inputs.prompt)
    if (!prompt.trim()) throw new Error('Agent node: prompt required')

    let assistantText = ''
    let lastMessages: import('../../../business/llm-provider').LlmMessage[] = []

    const hubModelId =
      typeof inputs.model_id === 'string' && inputs.model_id.trim()
        ? inputs.model_id.trim()
        : undefined
    const extraSystem =
      typeof inputs.system === 'string' && inputs.system.trim() ? inputs.system.trim() : ''

    const toolSurface = new RunToolSurface(
      ctx.tools,
      ctx.getToolUseCount ? { getUseCount: ctx.getToolUseCount } : undefined,
    )
    const buildPrompt = ctx.buildSystemPrompt
    if (!buildPrompt) throw new Error('Agent node: buildSystemPrompt not injected')
    const baseSystem = await buildPrompt({
      registry: ctx.tools,
      toolSurface,
      extraSystem: extraSystem || undefined,
    })

    for await (const ev of ctx.agentRunner.run({
      input: prompt,
      // 隔离：不带入主会话 history，避免与 Chat 混写
      history: [],
      requestId: `${ctx.runId}-agent`,
      sessionId: ctx.sessionId,
      userId: ctx.userId,
      signal: ctx.signal,
      tools: () => toolSurface.toOpenAiTools(),
      toolSurface,
      sandboxRoot: ctx.sandboxRoot,
      cgroupPath: ctx.cgroupPath,
      systemdSlice: ctx.systemdSlice,
      onMessagesUpdate: (msgs) => {
        lastMessages = msgs
        // 故意不写 ctx.memory.setLlmMessages —— 保护主会话上下文
      },
      llmOptions: {
        hubModelId,
        systemPrompt: baseSystem,
      },
    })) {
      if (ev.type === 'token') {
        assistantText += (ev as Extract<AgentStreamEvent, { type: 'token' }>).text
      } else if (ev.type === 'error') {
        throw new Error((ev as Extract<AgentStreamEvent, { type: 'error' }>).message)
      }
    }

    const finalText =
      assistantText ||
      (() => {
        const last = [...lastMessages].reverse().find((m) => m.role === 'assistant')
        return typeof last?.content === 'string' ? last.content : ''
      })()

    return [finalText, finalText]
  },
})
