// agent/runner.ts — the single async-generator main loop.
import type { AgentEvent } from '../feed/events.js'
import type { RunParams, TurnSnapshot, ToolContext, CallToolResult, StreamBlock } from './types.js'
import type { LlmStreamItem, LlmMessage } from '@waw/llm-compat'
import type { LlmProvider } from './llm.js'
import { detectToolApproval, deniedApprovalResult, parseHtlAnswer } from './approval.js'
import { compactNote, compactToTarget, tokenCount } from './context.js'
import type { ToolExecutor } from './tool-executor.js'
import { ASK_HUMAN_TOOL } from './tools/ask-human.js'
import { toolNote } from './tool-note.js'
import { coalesceBlocks } from './snapshot.js'
import type { QueuedUserInput } from './action-queue.js'
import { fmtMs } from '../lib/format.js'
import { createChain, type Chain } from '../core/chain.js'
import type { CompactionConnector, HitlConnector } from '../core/connectors.js'

/**
 * Text length at which a single-frame stream is worth calling out: below this
 * a one-shot reply ("在的") is normal and saying anything would be noise.
 */
const NON_STREAM_MIN_CHARS = 40

/** Merge a batch of queued user messages into one prompt, numbered in order. */
function buildQueuedPrompt(users: QueuedUserInput[]): string {
  const parts = users.map((u, i) => `[排队请求 ${i + 1}] ${u.text}`)
  return `用户在对话进行中追加了以下排队请求，请一并处理（数量：${users.length}）：\n${parts.join('\n')}`
}

/** Priority contract: the model should honor P1/P2/P3 (or judge itself). */
const QUEUED_PRIORITY_REMINDER = `（系统提示）以下是用户在运行期间追加的排队请求。请：
1. 识别每条请求的优先级：用户若明确标注 P1/P2/P3，按标注执行（数字越小优先级越高）；未标注时由你自主判断。
2. 这些请求不分先后顺序，请按优先级从高到低一并处理，不要遗漏任何一条。
3. 处理时以当前对话上下文为准，把它们作为追加到当前任务中的新指令看待。`

/** Close-of-run stats carried on the `close` block for the frontend ledger. */
function closeStats(
  llmMs: number,
  toolMs: number,
  toolCount: number,
): { durationMs: number; llmMs: number; toolMs: number; toolCount: number } {
  // Active work only: the total is the sum of the measured phases (model
  // streaming + tool execution), so HITL waits for a human never inflate the
  // runtime ledger.
  return { durationMs: llmMs + toolMs, llmMs, toolMs, toolCount }
}

export interface RunnerDeps {
  llm: LlmProvider
  executor: ToolExecutor
  workspaceRoot: string
  systemPrompt?: string
  contextTokens: number
  /** Compact automatically before a turn when the context is over the threshold. */
  autoCompact?: boolean
  /** The fraction of the budget that triggers it. */
  compactThreshold?: number
  /**
   * Compaction as a CAPABILITY, rather than a pair of settings frozen at boot.
   *
   * `autoCompact` says whether to compact but cannot say whether the capability
   * is there: it is read once at composition time, so a module switched off later
   * never reaches this loop. The connector is asked PER TURN instead, and returns
   * null when compaction is off — the same "send them as they are" answer this
   * code already handles for "under the threshold".
   *
   * When present it wins over `autoCompact`, which stays for callers that predate
   * the module system.
   */
  compaction?: CompactionConnector<LlmMessage>
  /**
   * The approval gate, as a capability.
   *
   * `required()` false means the gate is OFF. That is NOT the same as "ask and
   * ignore the answer": the tool has already returned "approval required", so the
   * call is re-issued with the retry context — the same path the approval would
   * have taken, without the asking. Skipping the prompt alone would leave the
   * command refused with nobody able to allow it.
   *
   * Absent means the gate is ON: a caller that predates the module system keeps
   * the safe behaviour rather than silently losing it.
   */
  hitl?: HitlConnector
  /**
   * The pluggable stage between the LLM's stream and the UI.
   *
   * `itemBlock` used to be called directly here, which made "what a stream item
   * becomes" a fixed property of the runner. Handing in a chain instead lets a
   * stage sit BEFORE the block is made (dropping a frame, rewriting its text) or
   * AFTER (annotating what the block carries) — and, because the default chain
   * holds exactly `itemBlock` and nothing else, a session with no plugins runs
   * the identical code path it did before.
   */
  itemToBlock?: Chain<LlmStreamItem, StreamBlock | null>
}

interface PendingToolCall {
  tool: string
  args: unknown
  callId: string
}

/**
 * The default stage: a stream item becomes a block, or nothing.
 *
 * Exported because it is the chain's terminal for every session that does not
 * replace it — a caller building a chain needs the same function the runner
 * would have used, not a copy of it.
 */
export function itemBlock(item: LlmStreamItem): StreamBlock | null {
  if (item.type === 'text') return { kind: 'text', text: item.text }
  if (item.type === 'thinking') return { kind: 'thinking', text: item.text }
  return null
}

/** The chain a run gets when its caller supplies none: just `itemBlock`. */
export function defaultItemChain(): Chain<LlmStreamItem, StreamBlock | null> {
  return createChain(itemBlock)
}

/** Reconstruct the `arguments` string for an assistant tool_call without double-encoding. */
function toolArgsString(args: unknown): string {
  if (typeof args === 'string') return args
  if (args && typeof args === 'object' && '_raw' in args && typeof args._raw === 'string') {
    return args._raw
  }
  return JSON.stringify(args ?? {})
}

/**
 * One LLM turn: stream items into blocks (recorded for the snapshot) + collect
 * tool calls, then push an `assistant` message capturing the turn so
 * `prepareMessagesForWire` can match each tool result to its producing call.
 */
async function* llmTurn(
  deps: RunnerDeps,
  messages: LlmMessage[],
  params: RunParams,
  blocks: StreamBlock[],
): AsyncGenerator<AgentEvent, PendingToolCall[]> {
  // Said out loud, because it is the one thing the agent does that DELETES
  // information: a context that quietly drops tool results behind the user's back is
  // its own kind of lie, and the drop is also why the next answer may be worse.
  //
  // Asked of the CONNECTOR when there is one, so a module switched off mid-session
  // is honoured HERE rather than only in the panel. The connector returns null when
  // compaction is off, which reads identically to "under the threshold" — both mean
  // send the messages as they are, and compaction is the one thing whose
  // off-direction must delete nothing.
  const report = deps.compaction
    ? deps.compaction.compact(messages, deps.contextTokens, deps.compactThreshold)
    : deps.autoCompact === false
      ? null // the user turned the automatic pass off; /compact still works on demand
      : compactToTarget(messages, deps.contextTokens, deps.compactThreshold)
  if (report)
    yield {
      type: 'block',
      block: {
        kind: 'meta',
        text: compactNote(report, deps.contextTokens),
      },
    }
  // Report the context actually being sent this turn so the metrics chip tracks
  // real usage (the demo baseline is no longer the only source).
  yield { type: 'metrics', metrics: { ctxUsed: tokenCount(messages) } }

  const calls: PendingToolCall[] = []
  let textAcc = ''
  // Frames of text the wire produced for this turn. ONE frame carrying a whole
  // paragraph means the upstream never streamed: it computed the answer, then
  // replayed it as a single delta. That is a gateway property, not a TUI one —
  // but silence here reads as a broken TUI, so it gets said out loud.
  let textFrames = 0
  let sawThinking = false
  const startedAt = Date.now()
  // Resolved once per turn rather than per item: a caller that supplies no chain
  // still gets one holding exactly `itemBlock`, so there is no second code path
  // for "no plugins".
  const itemToBlock = deps.itemToBlock ?? defaultItemChain()
  for await (const item of deps.llm.stream(messages, params.signal, params.tools(), {
    systemPrompt: deps.systemPrompt,
  })) {
    const b = itemToBlock.run(item)
    if (b) {
      blocks.push(b)
      yield { type: 'block', block: b }
    }
    if (item.type === 'tool_call') {
      calls.push({ tool: item.tool, args: item.args, callId: item.callId })
    } else if (item.type === 'text') {
      textFrames += 1
      textAcc += item.text
    } else if (item.type === 'thinking' && item.text.trim()) {
      // Reasoning counts as output: a model that only thought still answered
      // something, and calling that "nothing returned" would be wrong.
      sawThinking = true
    }
  }

  if (calls.length === 0 && !textAcc.trim() && !sawThinking) {
    // Nothing came back: no text, no tool call, no reasoning. Closing as done
    // without a word is how an endpoint answering 200 with an empty body looked
    // exactly like a model with nothing to say.
    yield {
      type: 'block',
      block: {
        kind: 'meta',
        err: true,
        text: '模型没有返回任何内容（无文本、无工具调用、无思考）——检查模型 id、端点地址与 wireFormat',
      },
    }
  }

  if (textFrames === 1 && textAcc.trim().length >= NON_STREAM_MIN_CHARS) {
    yield {
      type: 'block',
      block: {
        kind: 'meta',
        text: `上游未流式 · 整段 ${textAcc.trim().length} 字在 ${fmtMs(Date.now() - startedAt)} 后一次到达`,
      },
    }
  }

  if (calls.length > 0 || textAcc.trim()) {
    const content = textAcc.trim()
    const assistant: LlmMessage = { role: 'assistant' }
    if (content) assistant.content = content
    if (calls.length > 0) {
      assistant.tool_calls = calls.map((c) => ({
        id: c.callId,
        type: 'function' as const,
        function: { name: c.tool, arguments: toolArgsString(c.args) },
      }))
    }
    messages.push(assistant)
  }
  return calls
}

/** Resolve a HITL answer or reject quickly when the run signal aborts. */
function raceWithSignal<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(new Error('aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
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
  // Active-work timing for this run (the conversation-level ledger folds these
  // via the closing block): `llmMs` = model streaming, `toolMs` = tool
  // execution (approval re-runs included, human HITL wait excluded). The
  // close block carries the sum as `durationMs` — wall time between turns is
  // never counted, the timer only runs while the agent is actually working.
  let llmMs = 0
  let toolMs = 0
  let toolCount = 0

  try {
    yield { type: 'state', state: 'run' }
    // The user block is owned by the frontend (rendered optimistically on
    // submit); keep it in the persistence list but do NOT re-yield it, or the
    // stream shows the prompt twice.
    blocks.push({ kind: 'user', text: params.prompt })
    yield { type: 'block', block: { kind: 'open', label: 'agent' } }
    messages.push({ role: 'user', content: params.prompt })

    for (;;) {
      // Drain queued interjections: batch consecutive user messages and inject
      // them (plus a priority reminder) into the conversation so the model
      // answers them within this run. Blocks are recorded for persistence but
      // NOT re-emitted — the frontend rendered them optimistically on submit.
      const queued = params.actionQueue?.dequeue() ?? []
      if (queued.length > 0) {
        messages.push({ role: 'user', content: buildQueuedPrompt(queued) })
        messages.push({ role: 'user', content: QUEUED_PRIORITY_REMINDER })
        blocks.push(...queued.map((q) => ({ kind: 'user' as const, text: q.text })))
      }

      const llmStart = Date.now()
      const calls: PendingToolCall[] = yield* llmTurn(deps, messages, params, blocks)
      llmMs += Date.now() - llmStart
      // Stop only when the model produced nothing to execute AND nothing was
      // queued mid-turn; otherwise loop again to drain a new interjection.
      if (calls.length === 0 && !(params.actionQueue?.hasMore() ?? false)) break

      for (const tc of calls) {
        toolCount++
        const ctx: ToolContext = {
          requestId: `run-${Date.now()}`,
          signal: params.signal,
          workspaceRoot: deps.workspaceRoot,
        }
        let result: CallToolResult
        // Tool timing spans the executor call(s) only — HITL waits for a human
        // answer are parked outside the measured window below.
        const toolStart = Date.now()
        let hitlMs = 0

        if (tc.tool === ASK_HUMAN_TOOL) {
          const q = String((tc.args as Record<string, unknown>).question ?? '')
          // HITL OFF means no human is reachable — so do not block on one.
          // This path raises the prompt itself instead of going through the
          // executor, so it needs its own check; without it "禁用 hitl" silenced
          // approval prompts while ask_human kept waiting on somebody who had
          // deliberately switched the gate off. Said plainly in the result so
          // the model knows why it got nothing, rather than reading silence as
          // a refusal it might retry.
          if (deps.hitl?.required() === false) {
            result = {
              content: [
                { type: 'text', text: 'hitl module is off: no human is available to answer' },
              ],
            }
          } else {
            const id = `hitl-${tc.callId}`
            const answerPromise = params.onHtl(id, q)
            yield { type: 'hitl', id, prompt: q }
            const hitlStart = Date.now()
            const answer = await raceWithSignal(answerPromise, params.signal)
            hitlMs += Date.now() - hitlStart
            yield { type: 'hitlDone', id }
            result = { content: [{ type: 'text', text: answer }] }
          }
        } else {
          const raw = await deps.executor.call(tc.tool, tc.args as Record<string, unknown>, ctx)
          const approval = detectToolApproval(tc.callId, parseToolPayload(raw))
          // With the HITL module OFF there is no gate — but the tool has already
          // come back saying "approval required", so simply skipping the prompt
          // would hand the model that refusal and let the command silently not
          // run. Worse than either state: refused, with nobody able to allow it.
          // So the call is RE-ISSUED with the retry context — the same execution
          // path the approval would have taken, minus the asking.
          const gateOff = approval !== null && deps.hitl?.required() === false
          if (approval && gateOff) {
            result = await deps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
              ...ctx,
              ...approval.retryCtx,
            })
          } else if (approval) {
            const id = approval.hitl.id
            const answerPromise = params.onHtl(id, approval.hitl.prompt)
            yield { type: 'hitl', id, prompt: approval.hitl.prompt }
            const hitlStart = Date.now()
            const answer = await raceWithSignal(answerPromise, params.signal)
            hitlMs += Date.now() - hitlStart
            yield { type: 'hitlDone', id }
            if (parseHtlAnswer(answer)) {
              result = await deps.executor.call(tc.tool, tc.args as Record<string, unknown>, {
                ...ctx,
                ...approval.retryCtx,
              })
            } else {
              result = deniedApprovalResult(approval.denyText)
            }
          } else {
            result = raw
          }
        }
        toolMs += Math.max(0, Date.now() - toolStart - hitlMs)

        const out = result.content
          .map((c) => ('text' in c ? c.text : JSON.stringify(c.json)))
          .join('\n')
        const isErr = result.isError === true
        // What it was told to do — one descriptive argument, not the payload.
        const note = toolNote(tc.tool, tc.args)
        const toolBlock: StreamBlock = {
          kind: 'tool',
          name: tc.tool,
          status: isErr ? 'err' : 'done',
          durationMs: Math.max(0, Date.now() - toolStart - hitlMs),
          ...(note ? { note } : {}),
          output: out,
        }
        blocks.push(toolBlock)
        yield { type: 'block', block: toolBlock }
        messages.push({ role: 'tool', tool_call_id: tc.callId, content: out })
      }
    }

    yield {
      type: 'block',
      block: { kind: 'close', stats: closeStats(llmMs, toolMs, toolCount) },
    }
    yield { type: 'state', state: 'done' }
  } catch (err) {
    // Never swallow the reason: "run failed" alone hides protocol/endpoint
    // problems (e.g. a gateway answering in the wrong wire protocol looks like an
    // empty answer). Truncated so one long message cannot blow up the frame.
    const reason = err instanceof Error ? err.message : String(err)
    yield {
      type: 'block',
      block: {
        kind: 'text',
        text: params.signal.aborted ? 'run interrupted' : `run failed · ${reason.slice(0, 200)}`,
      },
    }
    // The frame still closes on error/abort so the divider rail ends cleanly
    // and the ledger gets the active time spent before the failure.
    yield {
      type: 'block',
      block: { kind: 'close', label: 'failed', stats: closeStats(llmMs, toolMs, toolCount) },
    }
    yield { type: 'state', state: 'err' }
    void err
  } finally {
    // The live stream keeps its per-delta blocks (the renderer merges them as it
    // draws), but what reaches the SESSION FILE is the coalesced transcript —
    // otherwise every save writes one block per token.
    const snap: TurnSnapshot = {
      messages,
      blocks: coalesceBlocks(blocks),
      title: params.prompt.slice(0, 40),
    }
    params.onTurnEnd?.(snap)
  }
}
