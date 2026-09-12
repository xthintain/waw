// agent/runner.ts — the single async-generator main loop.
import type { AgentEvent } from '../feed/events.js'
import type { RunParams, TurnSnapshot, ToolContext, CallToolResult, StreamBlock } from './types.js'
import type { LlmStreamItem, LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'
import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'
import { tokenCount, shouldCompact, compact } from './context.js'
import type { ToolExecutor } from './tool-executor.js'
import { ASK_HUMAN_TOOL } from './tools/ask-human.js'

export interface RunnerDeps {
  llm: LlmProvider
  executor: ToolExecutor
  workspaceRoot: string
  systemPrompt?: string
  contextTokens: number
}

interface PendingToolCall {
  tool: string
  args: Record<string, unknown>
  callId: string
}

function itemBlock(item: LlmStreamItem): StreamBlock | null {
  if (item.type === 'text') return { kind: 'text', text: item.text }
  if (item.type === 'thinking') return { kind: 'thinking', text: item.text }
  return null
}

/** One LLM turn: stream items into blocks (recorded for the snapshot) + collect tool calls. */
async function* llmTurn(
  deps: RunnerDeps,
  messages: LlmMessage[],
  params: RunParams,
  blocks: StreamBlock[],
): AsyncGenerator<AgentEvent, PendingToolCall[]> {
  const used = tokenCount(messages)
  if (shouldCompact(used, deps.contextTokens)) {
    const comp = compact(messages)
    messages.length = 0
    messages.push(...comp)
  }

  const calls: PendingToolCall[] = []
  for await (const item of deps.llm.stream(messages, params.signal, params.tools(), {
    systemPrompt: deps.systemPrompt,
  })) {
    const b = itemBlock(item)
    if (b) {
      blocks.push(b)
      yield { type: 'block', block: b }
    }
    if (item.type === 'tool_call') {
      calls.push({
        tool: item.tool,
        args: item.args as Record<string, unknown>,
        callId: item.callId,
      })
    }
  }
  return calls
}

/** Extract the JSON payload for approval detection (or pass through the raw result). */
function parseToolPayload(result: CallToolResult): unknown {
  const first = result.content[0]
  if (first && 'text' in first) {
    try {
      return JSON.parse(first.text)
    } catch {
      return first.text
    }
  }
  return null
}

export async function* runAgent(params: RunParams, deps: RunnerDeps): AsyncIterable<AgentEvent> {
  const { messages } = params
  const blocks: StreamBlock[] = []

  try {
    yield { type: 'state', state: 'run' }
    yield { type: 'block', block: { kind: 'user', text: params.prompt } }
    yield { type: 'block', block: { kind: 'open', label: 'agent' } }
    messages.push({ role: 'user', content: params.prompt })

    for (;;) {
      const calls: PendingToolCall[] = yield* llmTurn(deps, messages, params, blocks)
      if (calls.length === 0) break

      for (const tc of calls) {
        const ctx: ToolContext = {
          requestId: `run-${Date.now()}`,
          signal: params.signal,
          workspaceRoot: deps.workspaceRoot,
        }
        let result: CallToolResult

        if (tc.tool === ASK_HUMAN_TOOL) {
          const q = String(tc.args.question ?? '')
          const id = `hitl-${tc.callId}`
          const answerPromise = params.onHtl(id, q)
          yield { type: 'hitl', id, prompt: q }
          result = { content: [{ type: 'text', text: await answerPromise }] }
        } else {
          const raw = await deps.executor.call(tc.tool, tc.args, ctx)
          const approval = detectToolApproval(tc.callId, parseToolPayload(raw))
          if (approval) {
            const answerPromise = params.onHtl(approval.hitl.id, approval.hitl.prompt)
            yield { type: 'hitl', id: approval.hitl.id, prompt: approval.hitl.prompt }
            if (parseHtlAnswer(await answerPromise)) {
              result = await deps.executor.call(tc.tool, tc.args, { ...ctx, ...approval.retryCtx })
            } else {
              result = deniedApprovalResult(approval.denyText)
            }
          } else {
            result = raw
          }
        }

        const out = result.content
          .map((c) => ('text' in c ? c.text : JSON.stringify(c.json)))
          .join('\n')
        const isErr = result.isError === true
        blocks.push({ kind: 'tool', name: tc.tool, status: isErr ? 'err' : 'done', output: out })
        yield {
          type: 'block',
          block: { kind: 'tool', name: tc.tool, status: isErr ? 'err' : 'done', output: out },
        }
        messages.push({ role: 'tool', tool_call_id: tc.callId, content: out })
      }
    }

    yield { type: 'block', block: { kind: 'close' } }
    yield { type: 'state', state: 'done' }
  } catch (err) {
    yield {
      type: 'block',
      block: { kind: 'text', text: params.signal.aborted ? 'run interrupted' : 'run failed' },
    }
    yield { type: 'state', state: 'err' }
    void err
  } finally {
    const snap: TurnSnapshot = { messages, blocks, title: params.prompt.slice(0, 40) }
    params.onTurnEnd?.(snap)
  }
}
