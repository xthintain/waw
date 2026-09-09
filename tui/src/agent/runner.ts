// 复制自 agent-service@8cce5c34 agents/agent-runner.ts（fork）。
// 剪除：@nestjs/common 装饰器（普通类）；present 卡片分支（PRESENT_TOOL/present-hitl/
// present-audit）；plan 审批持续态（runPlanApproved/retryCtxIsPlan）；RunParams 的
// cgroupPath/systemdSlice/remoteTargetId/remoteWorkspaceRoot/onContextLimit
//（TUI v1 无沙箱隔离/远端/上下文压缩）；toolSurface 已恢复（run-controller 每 run 创建）。
// Agent 运行器：工具循环 + HITL + 中断；支持 history 回喂与 resume。
// 单一职责：编排流式事件与多轮对话，不含存储/UI 细节。
import { randomUUID } from 'node:crypto'
import type { AgentStreamEvent, CallToolResult, PendingHitl } from '@waw/shared-types'
import { SHELL_HITL_APPROVE, SHELL_HITL_DENY } from '@waw/shared-types'
import type { LlmMessage, LlmProvider, LlmStreamOptions, LlmUserContentPart } from './llm.js'
import type { OpenAiTool } from './tools/registry.js'
import { ToolExecutor } from './tools/executor.js'
import { sanitizeToolCallArgs } from './tools/repair-shell-json-escape.js'
import { HITL_TOOL } from './tools/human-input.tool.js'
import { AGENT_SYSTEM_PROMPT } from './system-prompt.js'
import { DEFAULT_MAX_TURN_NUDGES, TURN_END_NUDGE, TurnEndTokenGate } from './turn-end.js'
import { ActionQueue, type QueuedAction } from './action-queue.js'
import { deniedApprovalResult, detectToolApproval } from './approval.js'
import { layerLogger } from '../logging/index.js'

const log = layerLogger('agent-runner', 'run', 'basic')

function dropTurnEndNudges(messages: LlmMessage[]): void {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (
      m.role === 'user' &&
      typeof m.content === 'string' &&
      m.content.startsWith('<waw:protocol>')
    ) {
      messages.splice(i, 1)
    }
  }
}

/** HITL 回调：runner 产 human_in_the_loop 后，TUI 收到用户回复调此回调解锁。 */
export type HitlCallback = (req: PendingHitl) => Promise<string>

export interface RunParams {
  /** 本轮用户输入；resume 且已有完整 messages 时可省略 */
  input?: string
  /** 会话历史（不含本轮 input）；与 messages 二选一优先 messages */
  history?: LlmMessage[]
  /** 直接指定完整初始 messages（resume：含历史 + 可选半截处理前状态） */
  messages?: LlmMessage[]
  requestId?: string
  sessionId?: string
  signal: AbortSignal
  /** 固定 tools，或每轮重取（插件注册后需刷新） */
  tools?: OpenAiTool[] | (() => OpenAiTool[])
  /** 本轮工具广告面，透传给 ToolContext（执行门 isDisabled 检查） */
  toolSurface?: import('./tools/tool-surface.js').RunToolSurface
  onHtl?: HitlCallback
  /** 可选安全上限（仅测试/运维显式传入）；默认不限制 tool 循环轮次。 */
  maxRounds?: number
  /** 未输出结束契约时的催促次数上限；默认 DEFAULT_MAX_TURN_NUDGES。 */
  maxTurnNudges?: number
  /** 每轮消息变更后回调（TUI history 落盘靠它） */
  onMessagesUpdate?: (messages: LlmMessage[]) => void
  /** 中断原因回调前的半截 assistant 文本 */
  onPartialText?: (text: string) => void
  /** 中断原因（供 interrupted 事件） */
  interruptReason?: 'user_interrupt' | 'disconnect' | 'client_abort' | 'regenerate'
  /** 单次 run 的 LLM 选项（推理强度） */
  llmOptions?: LlmStreamOptions
  /** 当前用户（工具上下文透传） */
  userId?: string
  /** 运行动作队列：传入时，每轮循环开头消费队列里的用户消息并合并重发。 */
  actionQueue?: ActionQueue
  /** 本轮工作区根：覆盖 composition 冻结的全局根（fs/shell 工具落根） */
  sandboxRoot?: string
  /** 可写根列表 */
  writableRoots?: string[]
  /** 当前 shell 代理设置（透传给工具上下文，shell::exec 据此注入代理 env） */
  shellProxy?: { url?: string; noProxy?: string }
}

const INTERRUPTED_TOOL_CONTENT = '{"interrupted":true}'

/** 打断时 assistant.tool_calls 可能已落盘但还没有 tool 结果；Responses 要求每个 call 都有 output。 */
function sealOrphanToolCalls(messages: LlmMessage[]): boolean {
  const have = new Set(
    messages
      .filter((m): m is Extract<LlmMessage, { role: 'tool' }> => m.role === 'tool')
      .map((m) => m.tool_call_id),
  )
  let added = false
  const snapshot = [...messages]
  for (const m of snapshot) {
    if (m.role !== 'assistant') continue
    for (const tc of m.tool_calls ?? []) {
      if (!tc.id || have.has(tc.id)) continue
      messages.push({ role: 'tool', tool_call_id: tc.id, content: INTERRUPTED_TOOL_CONTENT })
      have.add(tc.id)
      added = true
    }
  }
  return added
}

function parseToolTextJson(result: CallToolResult): unknown {
  const text = result.content.find((c) => c.type === 'text')?.text
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function isHitlApproved(response: string): boolean {
  const t = response.trim().toLowerCase()
  return (
    t === SHELL_HITL_APPROVE ||
    t === 'approved' ||
    t === 'allow' ||
    t === 'yes' ||
    t === 'y' ||
    t === '同意' ||
    t === '允许' ||
    t === '批准' ||
    t === '确认'
  )
}

/** 运行中排队用户消息合并构建：按序编号，优先级由模型识别。 */
function buildMergedUserPrompt(users: QueuedAction[]): string {
  const parts = users.map((u, i) => `[排队请求 ${i + 1}] ${u.text}`)
  return `用户在对话进行中追加了以下排队请求，请一并处理（数量：${users.length}）：\n${parts.join('\n')}`
}

function buildMergedUserMessage(users: QueuedAction[]): LlmMessage {
  const text = buildMergedUserPrompt(users)
  const imageParts: LlmUserContentPart[] = users.flatMap((u) => u.imageParts ?? [])
  if (imageParts.length === 0) return { role: 'user', content: text }
  return { role: 'user', content: [{ type: 'text', text }, ...imageParts] }
}

/** 优先级指引：让模型识别并遵守 P1/P2/P3（用户未标注时由模型自主判断）。 */
const QUEUED_INPUT_PRIORITY_REMINDER = `（系统提示）以下是用户在运行期间追加的排队请求。请：
1. 识别每条请求的优先级：用户若明确标注 P1/P2/P3，按标注执行（数字越小优先级越高）；未标注时由你自主判断。
2. 这些请求不分先后顺序，请按优先级从高到低一并处理，不要遗漏任何一条。
3. 处理时以当前对话上下文为准，把它们作为追加到当前任务中的新指令看待。`

export class AgentRunner {
  constructor(
    private readonly llm: LlmProvider,
    private readonly executor?: ToolExecutor,
  ) {}

  async *run(params: RunParams): AsyncIterable<AgentStreamEvent> {
    const requestId = params.requestId ?? randomUUID()
    const sessionId = params.sessionId ?? ''
    const { signal } = params
    const startedAt = Date.now()
    const resolveTools = (): OpenAiTool[] =>
      typeof params.tools === 'function' ? params.tools() : (params.tools ?? [])
    let round = 0
    const messages: LlmMessage[] = params.messages
      ? [...params.messages]
      : [
          ...(params.history ?? []),
          ...(params.input ? [{ role: 'user' as const, content: params.input }] : []),
        ]

    log.info(
      {
        requestId,
        sessionId,
        type: 'agent.run.start',
        inputLen: params.input?.length ?? 0,
        messageCount: messages.length,
      },
      'agent run start',
    )

    if (messages.length === 0) {
      log.warn(
        { requestId, sessionId, type: 'agent.run.failed', reason: 'empty messages' },
        'agent run failed: empty messages',
      )
      yield { type: 'error', message: 'empty messages: need input or history', requestId }
      return
    }

    const notify = (): void => {
      params.onMessagesUpdate?.([...messages])
    }
    notify()

    const maxTurnNudges = params.maxTurnNudges ?? DEFAULT_MAX_TURN_NUDGES
    let turnNudges = 0
    const toolCtxBase = {
      requestId,
      signal,
      toolSurface: params.toolSurface,
      userId: params.userId,
      sessionId,
      sandboxRoot: params.sandboxRoot,
      writableRoots: params.writableRoots,
      shellProxy: params.shellProxy,
    }

    try {
      for (;;) {
        if (params.maxRounds != null && round >= params.maxRounds) break
        if (signal.aborted) {
          yield* this.interrupted(params, requestId, sessionId, messages, notify)
          return
        }
        // —— 运行动作队列：消费排队中的用户消息，合并重发（真正插队）——
        if (params.actionQueue) {
          const d = params.actionQueue.dequeue()
          if (d && d.kind === 'user' && d.actions.length > 0) {
            const merged = buildMergedUserMessage(d.actions)
            messages.push(merged)
            messages.push({ role: 'user', content: QUEUED_INPUT_PRIORITY_REMINDER })
            notify()
            // 注入后继续本轮 LLM（下一行 llm.stream 会读到新 user 消息）
          }
        }

        const tools = resolveTools()
        const toolCalls: Array<{ tool: string; args: unknown; callId: string }> = []
        const textParts: string[] = []
        const turnGate = new TurnEndTokenGate()
        const thinkingTurnGate = new TurnEndTokenGate()
        let responseEnded = false
        const llmOptions = {
          ...params.llmOptions,
          systemPrompt: params.llmOptions?.systemPrompt ?? AGENT_SYSTEM_PROMPT,
        }
        for await (const item of this.llm.stream(messages, signal, tools, llmOptions)) {
          if (signal.aborted) {
            params.onPartialText?.(textParts.join(''))
            yield* this.interrupted(params, requestId, sessionId, messages, notify)
            return
          }
          if (item.type === 'text') {
            const { emit, ended } = turnGate.push(item.text)
            if (emit) {
              textParts.push(emit)
              yield { type: 'token', text: emit, requestId }
            }
            if (ended) {
              params.onPartialText?.(textParts.join(''))
              responseEnded = true
              break
            }
          } else if (item.type === 'thinking') {
            const { emit, ended } = thinkingTurnGate.push(item.text)
            if (emit) yield { type: 'thinking', text: emit, requestId }
            if (ended) {
              responseEnded = true
              break
            }
          } else if (item.type === 'tool_call') {
            const args = sanitizeToolCallArgs(item.tool, item.args)
            const call = { ...item, args }
            toolCalls.push(call)
          }
        }
        const flushedText = turnGate.flush()
        if (flushedText.emit) {
          textParts.push(flushedText.emit)
          yield { type: 'token', text: flushedText.emit, requestId }
        }
        const flushedThinking = thinkingTurnGate.flush()
        if (flushedThinking.emit) {
          yield { type: 'thinking', text: flushedThinking.emit, requestId }
        }
        responseEnded = responseEnded || flushedText.ended || flushedThinking.ended
        const visibleText = textParts.join('')

        // 结束契约终止整个 agent run，优先于同一响应中的任何工具调用。
        // tool_call 在确认本次响应不含契约前不会转发，因此也不会留下虚假的运行中工具卡。
        if (responseEnded) {
          if (visibleText) {
            messages.push({ role: 'assistant', content: visibleText })
            notify()
          }
          dropTurnEndNudges(messages)
          notify()
          log.info(
            {
              requestId,
              sessionId,
              type: 'agent.run.done',
              ms: Date.now() - startedAt,
              rounds: round,
              via: 'turn_end',
              discardedToolCalls: toolCalls.length,
            },
            'agent run done',
          )
          yield { type: 'done', requestId }
          return
        }

        for (const call of toolCalls) {
          yield {
            type: 'tool_call',
            tool: call.tool,
            args: call.args,
            callId: call.callId,
            requestId,
          }
        }

        if (toolCalls.length === 0) {
          if (visibleText) {
            messages.push({ role: 'assistant', content: visibleText })
            notify()
          }
          if (signal.aborted) {
            yield* this.interrupted(params, requestId, sessionId, messages, notify)
            return
          }
          turnNudges += 1
          if (turnNudges > maxTurnNudges) {
            dropTurnEndNudges(messages)
            notify()
            log.warn(
              {
                requestId,
                sessionId,
                type: 'agent.run.done',
                ms: Date.now() - startedAt,
                rounds: round,
                via: 'turn_end_nudge_cap',
                turnNudges,
              },
              'agent run done (turn-end nudge cap)',
            )
            yield { type: 'done', requestId }
            return
          }
          log.info(
            { requestId, sessionId, turnNudges, empty: visibleText.length === 0 },
            'turn-end contract missing, nudge continue',
          )
          messages.push({ role: 'user', content: TURN_END_NUDGE })
          notify()
          continue
        }

        messages.push({
          role: 'assistant',
          content: textParts.join('') || undefined,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.callId,
            type: 'function' as const,
            function: { name: tc.tool, arguments: JSON.stringify(tc.args) },
          })),
        })
        notify()

        for (const tc of toolCalls) {
          if (signal.aborted) {
            yield* this.interrupted(params, requestId, sessionId, messages, notify)
            return
          }
          let toolResultText: string
          if (tc.tool === HITL_TOOL) {
            const prompt = (tc.args as { prompt?: string }).prompt ?? ''
            const hitl: PendingHitl = { callId: tc.callId, prompt, kind: 'prompt' }
            yield {
              type: 'human_in_the_loop',
              prompt: hitl.prompt,
              callId: tc.callId,
              requestId,
              kind: hitl.kind,
            }
            if (params.onHtl) {
              const response = await params.onHtl(hitl)
              if (signal.aborted) {
                yield* this.interrupted(params, requestId, sessionId, messages, notify)
                return
              }
              toolResultText = response
            } else {
              toolResultText = '[no HITL channel]'
            }
            yield {
              type: 'tool_result',
              callId: tc.callId,
              result: { content: [{ type: 'text', text: toolResultText }] },
              requestId,
            }
          } else if (this.executor) {
            let result = await this.executor.call(tc.tool, tc.args, toolCtxBase)
            const approval = detectToolApproval(tc.tool, tc.callId, parseToolTextJson(result))
            if (approval) {
              log.info(
                {
                  requestId,
                  sessionId,
                  type: 'approval.start',
                  tool: tc.tool,
                  kind: approval.hitl.kind,
                },
                'tool approval start',
              )
              yield {
                type: 'human_in_the_loop',
                prompt: approval.hitl.prompt,
                callId: tc.callId,
                requestId,
                kind: approval.hitl.kind,
                shell: approval.hitl.shell,
              }
              const response = params.onHtl ? await params.onHtl(approval.hitl) : SHELL_HITL_DENY
              if (signal.aborted) {
                yield* this.interrupted(params, requestId, sessionId, messages, notify)
                return
              }
              if (isHitlApproved(response)) {
                log.info(
                  {
                    requestId,
                    sessionId,
                    type: 'approval.approved',
                    tool: tc.tool,
                    kind: approval.hitl.kind,
                  },
                  'tool approval approved',
                )
                result = await this.executor.call(tc.tool, tc.args, {
                  ...toolCtxBase,
                  ...approval.retryCtx,
                })
              } else {
                log.warn(
                  {
                    requestId,
                    sessionId,
                    type: 'approval.rejected',
                    tool: tc.tool,
                    kind: approval.hitl.kind,
                  },
                  'tool approval rejected',
                )
                // 标准 deny 用预置 denyText；E=deny+explain 自定义文本原样作拒绝原因回喂模型
                result = deniedApprovalResult(
                  response === SHELL_HITL_DENY ? approval.denyText : response,
                )
              }
            }
            yield { type: 'tool_result', callId: tc.callId, result, requestId }
            toolResultText = JSON.stringify(result.content)
          } else {
            toolResultText = '[tool executor unavailable]'
            yield {
              type: 'tool_result',
              callId: tc.callId,
              result: { content: [{ type: 'text', text: toolResultText }], isError: true },
              requestId,
            }
          }
          messages.push({ role: 'tool', tool_call_id: tc.callId, content: toolResultText })
          notify()
        }
        round++
        turnNudges = 0
      }
      if (params.maxRounds != null) {
        if (!signal.aborted) {
          log.info(
            {
              requestId,
              sessionId,
              type: 'agent.run.done',
              ms: Date.now() - startedAt,
              rounds: round,
            },
            'agent run done (maxRounds reached)',
          )
          yield { type: 'done', requestId }
        } else {
          yield* this.interrupted(params, requestId, sessionId, messages, notify)
        }
      }
    } catch (err) {
      if (signal.aborted) {
        yield* this.interrupted(params, requestId, sessionId, messages, notify)
        return
      }
      log.error(
        {
          requestId,
          sessionId,
          type: 'agent.run.failed',
          err: err instanceof Error ? err.message : String(err),
          ms: Date.now() - startedAt,
        },
        'agent run failed',
      )
      yield {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
        requestId,
      }
    }
  }

  private async *interrupted(
    params: RunParams,
    requestId: string,
    sessionId: string,
    messages: LlmMessage[],
    notify: () => void,
  ): AsyncIterable<AgentStreamEvent> {
    if (sealOrphanToolCalls(messages)) notify()
    log.warn(
      {
        requestId,
        sessionId,
        type: 'agent.run.interrupted',
        reason: params.interruptReason ?? 'client_abort',
      },
      'agent run interrupted',
    )
    yield {
      type: 'interrupted',
      requestId,
      sessionId,
      reason: params.interruptReason ?? 'client_abort',
    }
  }
}
